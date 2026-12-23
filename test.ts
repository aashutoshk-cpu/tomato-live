import { grant } from "./fleet.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { pool, redis, position } from "./db.ts";
import { dispatch } from "./worker.ts";
import {
  base,
  actors,
  place,
  status,
  pay,
  api,
  gps,
  offers,
  accept,
  near,
} from "./client.ts";
test("payment, ownership, dispatch, timeout, contention, tracking and release", async (t) => {
  await redis.connect();
  t.after(async () => {
    await pool.end();
    redis.destroy();
  });
  const {
    customers: [c, other],
    restaurants: [s],
    riders: [r, b],
  } = await actors(2, 2);
  if (process.env.TEST_GPS_PORT && process.env.ISOLATED_LOAD === "1") {
    const service = { token: grant([r, b]) };
    const post = (path: string, data: object, actor = service) =>
      fetch(
        "http://127.0.0.1:" + process.env.TEST_GPS_PORT + "/api/fleet/" + path,
        {
          method: "POST",
          headers: {
            authorization: "Bearer " + actor.token,
            "content-type": "application/json",
          },
          body: JSON.stringify(data),
        },
      );
    const member = (actor: typeof r) => ({ id: actor.id, token: actor.token });
    const enroll = (other: typeof r) =>
      post("enroll", { members: [member(r), member(other)] });
    assert.equal((await enroll({ ...b, token: r.token })).status, 403);
    assert.equal((await enroll({ ...b, token: "bad" })).status, 401);
    assert.equal((await enroll(r)).status, 400);
    const { session } = (await (await enroll(b)).json()) as { session: string };
    const fixes = [
      { id: r.id, ...near, sequence: 1, timestamp: new Date().toISOString() },
      { id: b.id, ...near, sequence: 1, timestamp: new Date().toISOString() },
    ];
    assert.equal((await post("locations", { session, fixes }, b)).status, 403);
    assert.equal(
      (await post("locations", { session, fixes: [fixes[1], fixes[0]] }))
        .status,
      403,
    );
    assert.equal(
      (await post("locations", { session, fixes: [fixes[0]] })).status,
      403,
    );
    assert.equal(
      (
        await post("locations", {
          session,
          fixes: [fixes[0], { ...fixes[1], lat: 100 }],
        })
      ).status,
      400,
    );
    assert.equal(await position(r.id), null);
    const reply: any = await (
      await post("locations", { session, fixes })
    ).json();
    assert.deepEqual(
      reply.acks.map((ack: any) => [ack.id, ack.updated]),
      [
        [r.id, true],
        [b.id, true],
      ],
    );
  }
  const docs: any = await (await fetch(new URL("/docs/json", base))).json();
  assert(docs.paths["/api/orders/{id}/track"]);
  const orders = await Promise.all(
    Array.from({ length: 100 }, () => place(c, s, "same")),
  );
  const [o] = orders;
  assert(orders.every((x) => x.id === o.id));
  await place(c, s, "same", 2, 409);
  await api("orders/" + o.id, other, undefined, {}, 403);
  await status(o, s, "ACCEPTED", 409);
  await pay(o, 401, "fake");
  await pay(o, 401, undefined, Math.floor(Date.now() / 1000) - 301);
  await pay({ ...o, total: 1 }, 409);
  await pay(o);
  await pay(o, 409);
  await status(o, s, "READY", 409);
  await status(o, s, "ACCEPTED");
  await status(o, s, "READY");
  await api(
    "riders/" + r.id + "/location",
    { token: "invalid" },
    near,
    {},
    401,
  );
  await api("riders/" + r.id + "/location", c, near, {}, 403);
  await gps(r);
  await gps(b, { ...near, lat: near.lat + 0.001 });
  assert.equal(
    (
      await gps(r, {
        ...near,
        timestamp: new Date(Date.now() - 5000).toISOString(),
      })
    ).updated,
    false,
  );
  await Promise.all(Array.from({ length: 8 }, dispatch));
  const [mine, theirs, again] = await Promise.all([
    offers(r),
    offers(b),
    offers(r),
  ]);
  assert.deepEqual(theirs, []);
  assert.deepEqual(again, mine);
  const [first] = mine;
  await api("riders/" + b.id + "/offers", r, undefined, {}, 403);
  assert.equal(first.order_id, o.id);
  await pool.query(
    "update offers set expires=now()-interval '1 second' where id=$1",
    [first.offer_id],
  );
  await accept(r, first, 409);
  await pool.query("update orders set due=now() where id=$1", [o.id]);
  await dispatch();
  const [second] = await offers(b);
  assert.equal(second.order_id, o.id);
  const attempts = await Promise.all(
    Array.from(
      { length: 50 },
      async () =>
        (
          await fetch(
            base + "riders/" + b.id + "/offers/" + second.offer_id + "/accept",
            { method: "POST", headers: { Authorization: "Bearer " + b.token } },
          )
        ).status,
    ),
  );
  assert.equal(attempts.filter((x) => x === 200).length, 1);
  assert.equal(attempts.filter((x) => x === 409).length, 49);
  await status(o, b, "PICKED_UP");
  const stream = await fetch(base + "orders/" + o.id + "/track", {
    headers: { Authorization: "Bearer " + c.token },
  });
  await api("orders/" + o.id + "/track", other, undefined, {}, 403);
  await api("admin/metrics", c, undefined, {}, 403);
  const secondStream = await fetch(base + "orders/" + o.id + "/track", {
    headers: { Authorization: "Bearer " + c.token },
    signal: AbortSignal.timeout(8000),
  });
  const mirror = secondStream.body!.getReader();
  assert.match(
    new TextDecoder().decode((await mirror.read()).value),
    /PICKED_UP/,
  );
  if (process.env.ADMIN_PASSWORD) {
    const admin = await api("auth/login", null, {
      password: process.env.ADMIN_PASSWORD,
    });
    const { tracking } = await api("admin/metrics", admin);
    assert.equal(tracking.streams, 2);
    assert.equal(tracking.users, 1);
    assert.equal(tracking.orders, 1);
  }
  const reader = stream.body!.getReader();
  assert.match(
    new TextDecoder().decode((await reader.read()).value),
    /PICKED_UP/,
  );
  await gps(b, { ...near, lat: 12.98 });
  assert.match(new TextDecoder().decode((await reader.read()).value), /12.98/);
  assert.match(new TextDecoder().decode((await mirror.read()).value), /12.98/);
  await reader.cancel();
  assert.equal(
    (await api("support/ask", c, { order_id: o.id, question: "why late?" }))
      .status,
    "PICKED_UP",
  );
  await status(o, b, "DELIVERED");
  assert.match(
    new TextDecoder().decode((await mirror.read()).value),
    /DELIVERED/,
  );
  assert((await mirror.read()).done);
  const cancelled = await place(c, s);
  await status(cancelled, c, "CANCELLED");
  await pay(cancelled);
  assert.equal(
    (await api("orders/" + cancelled.id, c)).payment_status,
    "REFUND_REQUESTED",
  );
  await api("riders/" + b.id + "/location", r, near, {}, 403);
  // Prime both windows so crossing a minute boundary cannot change this assertion.
  const minute = Math.floor(Date.now() / 60000);
  for (const window of [minute, minute + 1]) {
    await redis.set("support/ask:" + c.id + ":" + window, "15", { EX: 65 });
  }
  await api("support/ask", c, { order_id: o.id, question: "Where?" }, {}, 429);

  // Exercise the freshness cutoff while the nearest candidate is still indexed.
  const key = "gps:" + b.id;
  const ttl = await redis.ttl(key);
  assert(ttl > 0 && ttl <= 60);
  const stale = JSON.parse((await redis.get(key))!);
  await redis.set(key, JSON.stringify({ ...stale, seen: Date.now() - 60001 }), {
    EX: 60,
  });
  assert.equal(await position(b.id), null);
  await gps(r, { ...near, lat: near.lat + 0.002 });
  const batch = await Promise.all(
    Array.from({ length: 10 }, async () => {
      const order = await place(c, s);
      await pay(order);
      await status(order, s, "ACCEPTED");
      return status(order, s, "READY");
    }),
  );
  await Promise.all(batch.map(() => dispatch()));
  assert.equal((await offers(r)).length, 2);
  assert.equal((await offers(b)).length, 0);
  for (const order of batch) await status(order, s, "CANCELLED", 403);
  for (const f of await offers(r)) await accept(r, f);
  const trip = await api("riders/" + r.id + "/route", r);
  assert.equal(trip.batched, process.env.BATCH_ROUTES !== "false");
  if (trip.batched)
    assert.deepEqual(
      trip.stops.map((s: any) => s.kind),
      ["pickup", "dropoff", "dropoff"],
    );
  await api("riders/" + r.id + "/route", b, undefined, {}, 403);
  await api("riders/" + r.id + "/route", c, undefined, {}, 403);
  for (const window of [minute, minute + 1])
    await redis.set("riders/:id/location:" + r.id + ":" + window, "60", {
      EX: 65,
    });
  await api("riders/" + r.id + "/location", r, near, {}, 429);
  await redis.del(["gps:" + r.id, key]);
  await pool.query(
    "update orders set due=null,status='CANCELLED',refund_requested=true where customer_id=$1 and status='READY'",
    [c.id],
  );
  await pool.query("update offers set state='released' where rider_id=$1", [
    r.id,
  ]);
});
