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
        `SELECT o.id,a.lng,a.lat FROM orders o JOIN actors a ON a.id=o.restaurant_id WHERE due<=now() AND status='READY' ORDER BY due LIMIT 1 FOR UPDATE OF o SKIP LOCKED`,
      )
    ).rows;
    if (!order) return false;
    const args = [order.id];
    await db.query(
      "UPDATE offers SET state='expired' WHERE order_id=$1 AND state='pending' AND expires<=clock_timestamp()",
      args,
    );
    // Start with the nearest 64. Widen to the complete radius if they are
    // full, stale or previously attempted. Never truncate retry rotation.
    const deadline = performance.now() + 500;
    search: for (const bounded of [true, false]) {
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
      const nearby = (bounded ? ranked.slice(0, 64) : ranked).map(
        (pair) => pair[0],
      );
      // Try unattempted riders first, then rotate oldest attempts to the front.
      const partial = bounded && nearby.length === 64;
      const candidates = await db.query(
        `SELECT a.id,a.capacity FROM unnest($1::uuid[]) WITH ORDINALITY n(id,rank)
 JOIN actors a USING(id)
 LEFT JOIN (SELECT rider_id,max(created) last FROM offers WHERE order_id=$2 GROUP BY rider_id) h ON h.rider_id=a.id
 WHERE (NOT $3::boolean OR h.last IS NULL) AND (SELECT count(*) FROM offers WHERE rider_id=a.id AND state IN ('pending','assigned'))<a.capacity
 ORDER BY h.last NULLS FIRST,n.rank`,
        [nearby, order.id, partial],
      );
      for (const rider of candidates.rows) {
        if (performance.now() >= deadline) break search;
        if (!(await position(rider.id))) continue;
        // A unique live slot is a reservation. Conflicting inserts wait or skip.
        const result = await db.query(
          `INSERT INTO offers(order_id,rider_id,slot)
 SELECT $1,$2,s FROM generate_series(1,$3::int) s WHERE NOT EXISTS
 (SELECT FROM offers WHERE rider_id=$2 AND slot=s AND state IN ('pending','assigned'))
 ORDER BY s LIMIT 1 ON CONFLICT DO NOTHING RETURNING expires`,
          [order.id, rider.id, rider.capacity],
        );
        if (result.rowCount) {
          await db.query(
            "UPDATE orders SET due=(SELECT expires FROM offers WHERE order_id=$1 AND state='pending') WHERE id=$1",
            args,
          );
          return true;
        }
      }
      if (!partial) break;
    }
    await db.query(
      "UPDATE orders SET due=clock_timestamp()+interval '1 second' WHERE id=$1",
      args,
    );
    return true;
  });
}
if (import.meta.main) {
  await connectStores();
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
