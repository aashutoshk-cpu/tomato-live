import test from "node:test";
import assert from "node:assert/strict";
import handler from "./demo-support.mjs";

test("support accepts limited categories, coalesces requests and fails closed", async (t) => {
  const ask = async (stage = "READY", method = "GET") => {
    const res = {
      setHeader() {},
      status(n) {
        this.code = n;
        return this;
      },
      end() {
        return this.code;
      },
      json(value) {
        return value.answer;
      },
    };
    return handler(
      {
        method,
        query: { stage, topic: "getOrderStatus", question: "private text" },
      },
      res,
    );
  };
  delete process.env.ANTHROPIC_API_KEY;
  assert.equal(await ask(), 503);
  process.env.ANTHROPIC_API_KEY = "mock";
  const upstream = t.mock.method(globalThis, "fetch", async (_, options) => {
    assert(!options.body.includes("private text"));
    return Response.json({
      content: [{ text: "Your meal is ready." }],
      stop_reason: "end_turn",
    });
  });
  assert.equal(await ask("unknown"), 400);
  assert.equal(await ask("READY", "POST"), 405);
  assert.deepEqual(await Promise.all([ask(), ask()]), [
    "Your meal is ready.",
    "Your meal is ready.",
  ]);
  assert.equal(upstream.mock.callCount(), 1);
  upstream.mock.mockImplementation(
    async () => new Response("private error", { status: 500 }),
  );
  for (let i = 0; i < 19; i++) assert.equal(await ask("PICKUP"), 503);
  assert.equal(await ask("PICKUP"), 429);
  assert.equal(await ask(), "Your meal is ready.");
});
