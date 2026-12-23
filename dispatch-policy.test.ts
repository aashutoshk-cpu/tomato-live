import test from "node:test";
import assert from "node:assert/strict";
import { riderRoute, dispatchPolicy } from "./dispatch-policy.ts";
const shop = { lat: 12.97, lng: 77.6 };
const order = (id: string, lng: number, status = "READY") => ({
  ...shop,
  id,
  restaurant_id: "one",
  status,
  request: { dropoff: { ...shop, lng } },
});
test("shared pickup chooses shorter delivery sequence, only with compatible detours", () => {
  const a = order("far", 77.62),
    b = order("near", 77.61);
  assert.deepEqual(
    riderRoute([a, b], shop).stops.map((s) => s.order_ids),
    [["far", "near"], ["near"], ["far"]],
  );
  assert.equal(riderRoute([a, order("west", 77.58)], shop).batched, false);
  assert.equal(
    riderRoute([a, { ...b, restaurant_id: "two" }], shop).batched,
    false,
  );
  assert.equal(riderRoute([a, b], null).batched, false);
  assert.equal(riderRoute([a, b], shop, false).batched, false);
  assert.equal(riderRoute([a], shop).batched, false);
  const picked = { ...a, status: "PICKED_UP" };
  assert.deepEqual(riderRoute([picked, b], shop).stops[0].order_ids, ["near"]);
  assert.equal(riderRoute([picked, b], a.request.dropoff).batched, false);
  assert.equal(
    riderRoute([picked, { ...b, status: "PICKED_UP" }], shop).stops.length,
    2,
  );
});
test("surge retry requires high demand and an exhausted search", () => {
  assert.equal(dispatchPolicy(3, 0).retryMs, 300);
  assert.equal(dispatchPolicy(2, 0).retryMs, 1000);
  assert.equal(dispatchPolicy(3, 2).surge, false);
  assert.equal(dispatchPolicy(3, 0, false).surge, false);
});
