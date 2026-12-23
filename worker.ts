import { dispatchPolicy } from "./dispatch-policy.ts";
import {
  transaction,
  boundedRedis,
  gpsStores,
  connectStores,
  position,
} from "./db.ts";
import { setTimeout as sleep } from "node:timers/promises";
export async function dispatch() {
  return transaction(async (db) => {
    const [order] = (
      await db.query(
        `SELECT o.id,o.restaurant_id,a.lng,a.lat FROM orders o JOIN actors a ON a.id=o.restaurant_id WHERE due<=now() AND status='READY' ORDER BY due LIMIT 1 FOR UPDATE OF o SKIP LOCKED`,
      )
    ).rows;
    if (!order) return false;
    const args = [order.id];
    await db.query(
      "UPDATE offers SET state='expired' WHERE order_id=$1 AND state='pending' AND expires<=clock_timestamp()",
      args,
    );
    // Stop the demand probe at three unreserved orders. In a surge search
    // the full radius and spread equal-distance offers across free slots.
    // Otherwise widen the shortlist only when the nearest 64 are exhausted.
    const demand =
      process.env.SURGE_DISPATCH === "false"
        ? 0
        : ((
            await db.query(
              `select id from orders o where restaurant_id=$1 and status='READY' and due is not null
         and not exists (select from offers f where f.order_id=o.id and state='pending') limit 3`,
              [order.restaurant_id],
            )
          ).rowCount ?? 0);
    const deadline = performance.now() + 500;
    let exhausted = false;
    search: for (const bounded of demand >= 3 ? [false] : [true, false]) {
      const matches = await Promise.all(
        gpsStores.map((store) =>
          boundedRedis(
            store.sendCommand([
              "GEOSEARCH",
              "geo",
              "FROMLONLAT",
              String(order.lng),
              String(order.lat),
              "BYRADIUS",
              "5",
              "km",
              "ASC",
              ...(bounded ? ["COUNT", "64"] : []),
              "WITHDIST",
            ]) as Promise<[string, string][]>,
          ).catch(() => null),
        ),
      );
      // A partial ranking could skip the nearest eligible rider.
      if (matches.some((m) => !m)) break;
      const ranked = matches
        .flatMap((m) => m ?? [])
        .sort((a, b) => Number(a[1]) - Number(b[1]));
      const shortlist = bounded ? ranked.slice(0, 64) : ranked;
      const nearby = shortlist.map((pair) => pair[0]);
      // Try unattempted riders first, then rotate oldest attempts to the front.
      const partial = bounded && nearby.length === 64;
      const candidates = await db.query(
        `SELECT a.id,a.capacity FROM unnest($1::uuid[], $4::float8[]) WITH ORDINALITY n(id,km,rank)
 JOIN actors a USING(id)
 LEFT JOIN (SELECT rider_id,max(created) last FROM offers WHERE order_id=$2 GROUP BY rider_id) h ON h.rider_id=a.id
 CROSS JOIN LATERAL (SELECT count(*) used FROM offers WHERE rider_id=a.id AND state IN ('pending','assigned')) slots
 WHERE (NOT $3::boolean OR h.last IS NULL) AND slots.used<a.capacity
 ORDER BY h.last NULLS FIRST,n.km,CASE WHEN $5 THEN a.capacity-slots.used END DESC,n.rank`,
        [
          nearby,
          order.id,
          partial,
          shortlist.map((p) => Number(p[1])),
          demand >= 3,
        ],
      );
      for (const rider of candidates.rows) {
        if (performance.now() >= deadline) break search;
        if (!(await position(rider.id))) continue;
        // Each slot gets its own INSERT. Concurrent workers may all find
        // slot one free in their snapshot. A loser must try slot two before
        // giving up on this rider. Both partial unique indexes remain final.
        for (let slot = 1; slot <= rider.capacity; slot++) {
          const result = await db.query(
            "INSERT INTO offers(order_id,rider_id,slot) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING expires",
            [order.id, rider.id, slot],
          );
          if (result.rowCount) {
            await db.query(
              "UPDATE orders SET due=(SELECT expires FROM offers WHERE order_id=$1 AND state='pending') WHERE id=$1",
              args,
            );
            return true;
          }
        }
      }
      if (!partial) {
        exhausted = true;
        break;
      }
    }
    const policy = dispatchPolicy(demand, 0, exhausted);
    await db.query(
      "UPDATE orders SET due=clock_timestamp()+$2::int*interval '1 millisecond' WHERE id=$1",
      [order.id, policy.retryMs],
    );
    return true;
  });
}
export async function runWorker() {
  for (const redis of gpsStores)
    setInterval(
      () =>
        redis
          .eval(
            `for _,id in ipairs(redis.call('ZRANGEBYSCORE','seen','-inf',ARGV[1],'LIMIT',0,1000)) do redis.call('ZREM','geo',id) redis.call('ZREM','seen',id) end`,
            { arguments: [String(Date.now() - 60000)] },
          )
          .catch(console.error),
      15000,
    );
  while (true) {
    try {
      if (!(await dispatch())) await sleep(100);
    } catch (e) {
      console.error(e);
      await sleep(500);
    }
  }
}

if (import.meta.main) {
  await connectStores();
  await runWorker();
}
