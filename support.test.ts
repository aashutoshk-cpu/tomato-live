import test from "node:test";
import assert from "node:assert/strict";
import { answer } from "./tracking.ts";

test("model can select a scoped tool but cannot supply status or choose a different order", async (t) => {
  process.env.LLM_URL = "http://localhost/mock";
  process.env.LLM_MODEL = "test";
  const facts = {
    status: "READY",
    delay_reason: "WAITING_FOR_RIDER",
    eta_minutes: 12,
  };
  let args = "{}";
  t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body));
    assert.equal(request.tools.length, 4);
    return Response.json({
      choices: [
        {
          message: {
            content: "DELIVERED",
            tool_calls: [
              { function: { name: "classifyDelayReason", arguments: args } },
            ],
          },
        },
      ],
    });
  });
  const valid = await answer("where?", facts);
  assert.equal(valid.source, "model");
  assert.equal(valid.value, "WAITING_FOR_RIDER");
  assert(!valid.answer.includes("DELIVERED"));
  args = '{"order_id":"other"}';
  const invalid = await answer("where?", facts);
  assert.equal(invalid.source, "local");
  assert.equal(invalid.value, "READY");
});

import { predict } from "./intent.ts";
test("local support selects the appropriate read-only tool", () => {
  assert.equal(predict("Where is my order?"), "getOrderStatus");
  assert.equal(predict("Why is it late?"), "classifyDelayReason");
  assert.equal(predict("When will my food arrive?"), "getDeliveryETA");
  assert.equal(predict("Where is the driver?"), "getRiderLocation");
});
