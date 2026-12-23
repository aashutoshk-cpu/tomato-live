import { riderRequest } from "./rider-http.ts";
import { createHmac, randomUUID } from "node:crypto";
export const base = "http://127.0.0.1:" + (process.env.PORT || 3000) + "/api/";
export const near = { lat: 12.9716, lng: 77.5946 };
export async function api(
  path: string,
  actor?: any,
  data?: any,
  headers = {},
  expected = 200,
) {
  const res = await fetch(base + path, {
    method: data ? "POST" : "GET",
    headers: {
      ...(data ? { "Content-Type": "application/json" } : {}),
      ...(actor ? { Authorization: "Bearer " + actor.token } : {}),
      ...headers,
    },
    body: JSON.stringify(data),
  });
  const body: any = await res.json();
  if (res.status !== expected)
    throw Error(path + " " + res.status + " " + JSON.stringify(body));
  return body;
}
export function actors(
  customers: number,
  riders: number,
  restaurants = 1,
  capacity = 2,
) {
  return api("eval/actors", null, {
    customers,
    riders,
    restaurants,
    near,
    rider_capacity: capacity,
  });
}
export function place(
  c: any,
  s: any,
  key: string = randomUUID(),
  quantity = 1,
  expected = 201,
) {
  return api(
    "orders",
    c,
    {
      restaurant_id: s.id,
      items: [{ item_id: "meal_1", quantity }],
      dropoff: { lat: near.lat + 0.012, lng: near.lng + 0.008 },
    },
    { "Idempotency-Key": key },
    expected,
  );
}
export function pay(
  o: any,
  expected = 200,
  secret = process.env.PAYMENT_WEBHOOK_SECRET!,
  t = Math.floor(Date.now() / 1000),
) {
  const event = {
    id: o.id,
    type: "payment.succeeded",
    data: { order_id: o.id, amount: o.total },
  };
  const sig = createHmac("sha256", secret)
    .update(t + "." + JSON.stringify(event))
    .digest("hex");
  return api(
    "payments/webhook",
    null,
    event,
    { "X-Signature": "t=" + t + ",v1=" + sig },
    expected,
  );
}
export const status = (o: any, a: any, status: string, expected = 200) =>
  api("orders/" + o.id + "/status", a, { status }, {}, expected);
const control =
  process.env.ISOLATED_LOAD === "1" && process.env.RIDER_FETCH_CONTROL === "1";
export const gps = (r: any, p: any = near) =>
  control
    ? api("riders/" + r.id + "/location", r, p)
    : riderRequest(base + "riders/" + r.id + "/location", r.token, p);
export const offers = async (r: any) =>
  control
    ? (await api("riders/" + r.id + "/offers", r)).offers
    : (await riderRequest(base + "riders/" + r.id + "/offers", r.token)).offers;
export const accept = (r: any, f: any, expected = 200) =>
  api(
    "riders/" + r.id + "/offers/" + f.offer_id + "/accept",
    r,
    {},
    {},
    expected,
  );
