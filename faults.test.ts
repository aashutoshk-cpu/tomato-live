import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import {
  actors,
  near,
  base,
  place,
  pay,
  status,
  accept,
  offers,
} from "./client.ts";
import { fleetRequest, grant } from "./fleet.ts";
import {
  pool,
  gpsStores,
  storeFor,
  connectStores,
  position,
  fleetBatch,
} from "./db.ts";
import { dispatch } from "./worker.ts";
import { riderRequest } from "./rider-http.ts";

test(
  "shard isolation, partial commits, lost replies, fencing and replica failover",
  { timeout: 15000 },
  async (t) => {
    const { TEST_GPS_PORT: first, BACKUP_PORT: second } = process.env;
    assert(
      process.env.ISOLATED_LOAD === "1" &&
        first &&
        second &&
        gpsStores.length === 2,
    );
    await connectStores();
    t.after(async () => {
      for (const store of gpsStores) store.destroy();
      await pool.end();
    });
    const {
      customers: [customer],
      restaurants: [shop],
      riders,
    } = await actors(1, 60);
    const members = gpsStores.map((store) => {
      const { id, token } = riders.find((r: any) => storeFor(r.id) === store);
      return { id, token };
    });
    const token = grant(members);
    const post = (port: string, path: string, body: object, key = token) =>
      riderRequest(
        "http://127.0.0.1:" + port + "/api/fleet/" + path,
        key,
        body,
      );
    const { session } = await post(first, "enroll", { members });
    const make = (sequence: number) => ({
      session,
      fixes: members.map(({ id }, i) => ({
        id,
        sequence,
        ...near,
        lat: near.lat + i * 0.005 + sequence * 0.00001,
        timestamp: new Date().toISOString(),
      })),
    });
    const outcomes = (result: any) => result.acks.map((a: any) => a.outcome);
    const original = make(1);
    await assert.rejects(post(second, "locations", original, grant(members)), {
      statusCode: 403,
    });
    await assert.rejects(post(first, "enroll", { members }, members[0].token), {
      statusCode: 403,
    });
    // Discard the real reply only after the upstream API acknowledged both writes.
    const proxy = createServer(async (req, res) => {
      let raw = "";
      for await (const part of req) raw += part;
      const receipt = await post(first, "locations", JSON.parse(raw));
      assert.deepEqual(outcomes(receipt), ["applied", "applied"]);
      res.destroy();
    });
    proxy.listen(0, "127.0.0.1");
    t.after(() => {
      proxy.close();
    });
    await once(proxy, "listening");
    const addr = proxy.address();
    assert(addr && typeof addr === "object");
    const replay = await fleetRequest("locations", token, original, undefined, [
      String(addr.port),
      second,
    ]);
    assert.deepEqual(outcomes(replay), ["duplicate", "duplicate"]);
    const ready = async () => {
      const o = await place(customer, shop);
      await pay(o);
      await status(o, shop, "ACCEPTED");
      await status(o, shop, "READY");
      return o;
    };
    const o = await ready();
    await dispatch();
    await accept(members[0], (await offers(members[0]))[0]);
    const pending = await ready();
    const pause = (ms: number) =>
      gpsStores[1].sendCommand(["CLIENT", "PAUSE", String(ms), "ALL"]);
    // Force an actual subscriber disconnect on the disposable shard too.
    const killed = await gpsStores[1].sendCommand([
      "CLIENT",
      "KILL",
      "TYPE",
      "pubsub",
    ]);
    assert(Number(killed) > 0);
    await pause(1100);
    const start = performance.now();
    const update = make(2);
    const [, partial] = await Promise.all([
      dispatch(),
      post(second, "locations", update),
    ]);
    const elapsed = performance.now() - start;
    t.diagnostic(
      "Dispatch and mixed batch completed in " +
        Math.round(elapsed) +
        " ms during a 1100 ms pause",
    );
    assert(elapsed < 750);
    assert.deepEqual(outcomes(partial), ["applied", "retryable"]);
    const row = await pool.query(
      "SELECT due>now() deferred FROM orders WHERE id=$1 FOR UPDATE NOWAIT",
      [pending.id],
    );
    assert(row.rows[0].deferred);
    const controller = new AbortController();
    t.after(() => controller.abort());
    const stream = await fetch(base + "orders/" + o.id + "/track", {
      headers: { authorization: "Bearer " + customer.token },
      signal: controller.signal,
    });
    assert.equal(stream.status, 200);
    const frame = new TextDecoder().decode(
      (await stream.body!.getReader().read()).value,
    );
    assert(frame.includes(members[0].id) && frame.includes('"stale":false'));
    assert(performance.now() - start < 1000);
    controller.abort();
    await wait(1250);
    await Promise.all(Array.from({ length: 8 }, dispatch));
    assert.equal(
      (
        await pool.query(
          "SELECT * FROM offers WHERE order_id=$1 AND state='pending'",
          [pending.id],
        )
      ).rowCount,
      1,
    );
    assert.deepEqual(outcomes(await post(first, "locations", update)), [
      "duplicate",
      "duplicate",
    ]);
    await pause(420);
    const newer = make(3);
    const sharedTime = newer.fixes[0].timestamp;
    for (const fix of newer.fixes) fix.timestamp = sharedTime;
    const compressed = {
      session,
      sequence: 3,
      timestamp: sharedTime,
      points: newer.fixes.map(({ id, lat, lng }) => ({ id, lat, lng })),
    };
    const retried = await fleetRequest(
      "locations",
      token,
      compressed,
      undefined,
      [first, second],
    );
    assert.deepEqual(outcomes(retried), ["duplicate", "duplicate"]);
    assert.deepEqual(outcomes(await post(second, "locations", original)), [
      "stale",
      "stale",
    ]);
    assert.deepEqual(outcomes(await post(first, "locations", newer)), [
      "duplicate",
      "duplicate",
    ]);
    await assert.rejects(
      post(second, "locations", {
        ...compressed,
        points: [...compressed.points].reverse(),
      }),
      { statusCode: 403 },
    );
    await assert.rejects(
      post(second, "locations", { ...compressed, fixes: newer.fixes }),
      { statusCode: 400 },
    );
    const conflict = structuredClone(newer);
    conflict.fixes[0].lng += 0.01;
    assert.deepEqual(outcomes(await post(first, "locations", conflict)), [
      "conflict",
      "duplicate",
    ]);
    const old = make(4);
    old.fixes.forEach(
      (f) => (f.timestamp = new Date(Date.now() - 70000).toISOString()),
    );
    assert.deepEqual(outcomes(await post(first, "locations", old)), [
      "stale",
      "stale",
    ]);
    assert.equal((await position(members[0].id)).lat, newer.fixes[0].lat);
    const epoch = Number(
      (
        await pool.query("SELECT epoch FROM fleet_sessions WHERE session=$1", [
          session,
        ])
      ).rows[0].epoch,
    );
    const rotated = await post(second, "enroll", { members });
    await assert.rejects(post(first, "locations", newer), { statusCode: 403 });
    const next = { ...make(1), session: rotated.session };
    assert.deepEqual(outcomes(await post(first, "locations", next)), [
      "applied",
      "applied",
    ]);
    assert.equal(
      (await fleetBatch([make(99).fixes[0]], epoch))[0].outcome,
      "stale",
    );
    // A sustained pause must exhaust retries without reporting success or
    // rolling back healthy writes. Recovery can still replay the same payload.
    await pause(1400);
    const stalled = { ...make(2), session: rotated.session };
    const stalledAt = performance.now();
    const exhausted = await fleetRequest(
      "locations",
      token,
      stalled,
      undefined,
      [first, second],
    );
    assert.deepEqual(outcomes(exhausted), ["duplicate", "retryable"]);
    assert(performance.now() - stalledAt < 1350);
    await wait(750);
    assert.deepEqual(outcomes(await post(second, "locations", stalled)), [
      "duplicate",
      "duplicate",
    ]);
    const shard = gpsStores[1];
    const pid = (await shard.info("server")).match(/process_id:(\d+)/)?.[1];
    assert(pid && pid === process.env.TEST_SECONDARY_PID);
    // Restart with an RDB snapshot to test persisted version fences and NOSCRIPT.
    await shard.sendCommand(["SHUTDOWN", "SAVE"]).catch(() => {});
    const health = async (port: string) =>
      (await (await fetch("http://127.0.0.1:" + port + "/health")).json()) as {
        unavailable: number;
      };
    assert.equal((await health(first)).unavailable, 1);
    const recovery = { ...make(3), session: rotated.session };
    assert.deepEqual(outcomes(await post(first, "locations", recovery)), [
      "applied",
      "retryable",
    ]);
    assert(await position(members[0].id));
    assert.equal(await position(members[1].id), null);
    for (let i = 0; i < 60 && !shard.isReady; i++) await wait(50);
    assert(shard.isReady);
    assert.notEqual(
      (await shard.info("server")).match(/process_id:(\d+)/)?.[1],
      pid,
    );
    // Sockets reconnect independently on each replica.
    for (const port of [first, second]) {
      for (let i = 0; i < 60 && (await health(port)).unavailable; i++)
        await wait(50);
      assert.equal((await health(port)).unavailable, 0);
    }
    const restored = await fleetRequest(
      "locations",
      token,
      stalled,
      undefined,
      [second, first],
    );
    assert.deepEqual(outcomes(restored), ["stale", "duplicate"]);
    assert.deepEqual(outcomes(await post(second, "locations", recovery)), [
      "duplicate",
      "applied",
    ]);
    t.diagnostic("Secondary restarted and recovered the last saved sequence");
    // Several riders on one shard share one notification. A duplicate must
    // never be reported as a new change alongside a genuinely newer fix.
    const same = riders
      .filter(
        (r: any) => storeFor(r.id) === gpsStores[0] && r.id !== members[0].id,
      )
      .slice(0, 2)
      .map(({ id, token }: any) => ({ id, token }));
    assert.equal(same.length, 2);
    const other = grant(same);
    const enrollment = await post(first, "enroll", { members: same }, other);
    const packet = {
      session: enrollment.session,
      sequence: 1,
      timestamp: new Date().toISOString(),
      points: same.map(({ id }: any) => ({ id, ...near })),
    };
    const feed = gpsStores[0].duplicate();
    await feed.connect();
    t.after(() => {
      feed.destroy();
    });
    const received: string[] = [];
    await feed.subscribe("tomato:gps", (ids) => {
      received.push(ids);
    });
    await post(first, "revoke", rotated);
    const [valid] = await Promise.all([
      post(second, "locations", packet, other),
      assert.rejects(post(second, "locations", recovery), { statusCode: 403 }),
      assert.rejects(post(second, "locations", packet, grant(same)), {
        statusCode: 403,
      }),
    ]);
    assert.deepEqual(outcomes(valid), ["applied", "applied"]);
    const mixed = {
      session: packet.session,
      fixes: packet.points.map((point: any, index: number) => ({
        ...point,
        sequence: index + 1,
        timestamp: packet.timestamp,
      })),
    };
    assert.deepEqual(outcomes(await post(first, "locations", mixed, other)), [
      "duplicate",
      "applied",
    ]);
    for (let attempt = 0; attempt < 30 && received.length < 2; attempt++)
      await wait(10);
    assert.deepEqual(received, [same[0].id + "," + same[1].id, same[1].id]);
    t.diagnostic(
      "Coalesced session checks and same-shard GPS notifications verified",
    );
    await assert.rejects(post(second, "locations", next), { statusCode: 403 });
    await assert.rejects(post(second, "enroll", { members }), {
      statusCode: 403,
    });
  },
);
