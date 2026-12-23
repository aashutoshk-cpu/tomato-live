// Use only on an isolated evaluator API. Creates one synthetic paid order.
import { createHmac, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
const origin = process.env.PUBLIC_API_ORIGIN;
const key = process.env.PAYMENT_WEBHOOK_SECRET;
const loopback = origin === "http://127.0.0.1:3101";
if (!origin || !key || (!loopback && !/^https:\/\/[a-z0-9.-]+$/i.test(origin)))
  throw Error("Configure the evaluation HTTPS origin and mock secret");
const auth = (a) => (a ? { authorization: "Bearer " + a.token } : {});
async function request(
  path,
  actor,
  body,
  expected = 200,
  headers = {},
  post = false,
) {
  const r = await fetch(origin + path, {
    method: body || post ? "POST" : "GET",
    headers: {
      ...auth(actor),
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
    redirect: "error",
  });
  assert.equal(r.status, expected, path + " returned " + r.status);
  return r.json();
}
assert((await request("/health")).ok);
const spec = await request("/docs/json");
assert(spec.paths["/api/orders/{id}/track"]);
const near = { lat: 12.873, lng: 77.576 };
const {
  customers: [c, other],
  riders: [r],
  restaurants: [s],
} = await request("/api/eval/actors", null, {
  customers: 2,
  riders: 1,
  restaurants: 1,
  rider_capacity: 2,
  near,
});
const orderBody = {
  restaurant_id: s.id,
  items: [{ item_id: "meal_1", quantity: 1 }],
  dropoff: { lat: 12.886, lng: 77.586 },
};
const headers = { "Idempotency-Key": randomUUID() };
const create = () => request("/api/orders", c, orderBody, 201, headers);
const order = await create();
assert.equal(order.id, (await create()).id);
const path = "/api/orders/" + order.id;
const rider = "/api/riders/" + r.id;
const transition = (status, actor = s, code = 200) =>
  request(path + "/status", actor, { status }, code);
await transition("ACCEPTED", s, 409);
const event = {
  id: randomUUID(),
  type: "payment.succeeded",
  data: { order_id: order.id, amount: order.total },
};
const t = Math.floor(Date.now() / 1000);
const payment = (secret, status) =>
  request("/api/payments/webhook", null, event, status, {
    "X-Signature":
      "t=" +
      t +
      ",v1=" +
      createHmac("sha256", secret)
        .update(t + "." + JSON.stringify(event))
        .digest("hex"),
  });
await payment(randomUUID(), 401);
await payment(key, 200);
await payment(key, 409);
await transition("ACCEPTED");
await request(rider + "/location", r, near);
await transition("READY");
let offer;
for (let n = 0; n < 20 && !offer; n++) {
  await sleep(250);
  offer = (await request(rider + "/offers", r)).offers.find(
    (o) => o.order_id === order.id,
  );
}
assert(offer, "No offer for seeded rider");
await request(
  rider + "/offers/" + offer.offer_id + "/accept",
  r,
  undefined,
  200,
  {},
  true,
);
await transition("PICKED_UP", r);
await request(path + "/track", other, undefined, 403);
const ac = new AbortController();
const stream = await fetch(origin + path + "/track", {
  headers: auth(c),
  signal: AbortSignal.any([ac.signal, AbortSignal.timeout(15000)]),
});
assert.equal(stream.status, 200);
assert.match(stream.headers.get("content-type"), /text\/event-stream/);
const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
async function until(text) {
  let data = "";
  while (!data.includes(text)) {
    const { value, done } = await reader.read();
    assert(!done);
    data += value;
  }
}
await until("PICKED_UP");
await request(rider + "/location", r, { ...near, lat: 12.88123 });
await until("12.88123");
ac.abort();
assert.equal(
  (
    await request("/api/support/ask", c, {
      order_id: order.id,
      question: "Where is my order?",
    })
  ).status,
  "PICKED_UP",
);
await transition("DELIVERED", r);
assert.equal((await request(path, c)).status, "DELIVERED");
console.log(
  "Verified docs, roles, idempotency, payment verification, dispatch, moving SSE, support and delivery.",
);
