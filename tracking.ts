import { predict } from "./intent.ts";
import { position, redis } from "./db.ts";
function distance(a: any, b: any) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((a.lat - b.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) *
      Math.cos(b.lat * rad) *
      Math.sin(((a.lng - b.lng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(h, 1)));
}
export async function snapshot(order: any, o: any) {
  const location = order.rider_id ? await position(order.rider_id) : null;
  const stale = !!order.rider_id && !location;
  const age = (Date.now() - o.changed.getTime()) / 60000;
  const remaining =
    distance(
      o.status === "PICKED_UP" && location ? location : o,
      o.request.dropoff,
    ) + (location && o.status === "READY" ? distance(location, o) : 0);
  const wait =
    o.status === "PLACED"
      ? 15
      : o.status === "ACCEPTED"
        ? Math.max(0, 15 - age)
        : o.status === "READY"
          ? location
            ? 2
            : 5
          : 0;
  const road =
    location && process.env.LOCAL_DEMO === "true"
      ? JSON.parse((await redis.get("demo:road:" + order.id)) || "null")
      : null;
  const routed =
    !!road &&
    road.rider === order.rider_id &&
    ["READY", "PICKED_UP"].includes(o.status);
  const traffic = routed && road.source !== "osm";
  const eta_minutes = routed
    ? Math.max(1, Math.ceil(road.seconds / 60))
    : o.status === "DELIVERED"
      ? 0
      : stale || o.status === "CANCELLED"
        ? null
        : Math.ceil(wait + remaining * 1.3 * 3);
  const delay_reason = stale
    ? "STALE_GPS"
    : o.status === "READY" && !location && age > 2
      ? "WAITING_FOR_RIDER"
      : o.status === "ACCEPTED" && age > 15
        ? "PREPARATION_OVERRUN"
        : o.status === "PLACED" && age > 5
          ? o.payment_id
            ? "WAITING_FOR_RESTAURANT"
            : "WAITING_FOR_PAYMENT"
          : null;
  return {
    ...order,
    location,
    stale,
    eta_minutes,
    delay_reason,
    traffic,
    trafficUpdatedAt: traffic ? road.refreshedAt : undefined,
    road: routed ? road.path : undefined,
    routeSource: routed ? road.source || "google" : undefined,
    trail: routed ? road.trail : undefined,
  };
}
export async function answer(question: string, facts: any) {
  const tools = {
    getOrderStatus: () => facts.status,
    getDeliveryETA: () => facts.eta_minutes,
    classifyDelayReason: () => facts.delay_reason,
    getRiderLocation: () => facts.location,
  };
  let intent = predict(question);
  let source = "local";
  if (process.env.LLM_URL && process.env.LLM_MODEL) {
    try {
      const result: any = await (
        await fetch(process.env.LLM_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + process.env.LLM_KEY,
          },
          signal: AbortSignal.timeout(4000),
          body: JSON.stringify({
            model: process.env.LLM_MODEL,
            messages: [{ role: "user", content: question }],
            tool_choice: "required",
            tools: Object.keys(tools).map((name) => ({
              type: "function",
              function: {
                name,
                parameters: {
                  type: "object",
                  properties: {},
                  additionalProperties: false,
                },
              },
            })),
          }),
        })
      ).json();
      const call = result.choices[0].message.tool_calls[0].function;
      if (
        Object.hasOwn(tools, call.name) &&
        JSON.stringify(JSON.parse(call.arguments)) === "{}"
      ) {
        intent = call.name;
        source = "model";
      }
    } catch {
      /* Continue with the same scoped tools offline. */
    }
  }
  const value = tools[intent as keyof typeof tools]();
  const status = tools.getOrderStatus(),
    eta_minutes = tools.getDeliveryETA(),
    delay_reason = tools.classifyDelayReason();
  const reasons: Record<string, string> = {
    WAITING_FOR_RIDER: "Your food is ready, and we’re still finding a rider.",
    PREPARATION_OVERRUN:
      "The kitchen has gone past the 15-minute preparation estimate.",
    STALE_GPS:
      "The rider’s last GPS update is over a minute old. I can’t confirm their current position.",
    WAITING_FOR_PAYMENT: "Payment confirmation is still pending.",
    WAITING_FOR_RESTAURANT: "The restaurant hasn’t accepted your order yet.",
  };
  const stages: Record<string, string> = {
    PLACED: "Your order has been placed.",
    ACCEPTED: "The restaurant is preparing your meal.",
    READY: facts.rider_id
      ? "Your meal is ready and a rider is heading to pick it up."
      : "Your meal is ready for pickup.",
    PICKED_UP: "Your rider has picked up your meal and is on the way.",
    DELIVERED: "Your order has been delivered.",
    CANCELLED: "Your order was cancelled.",
  };
  let message = stages[status];
  if (intent === "classifyDelayReason")
    message =
      reasons[delay_reason] ||
      message + " I don’t see a confirmed reason for a delay.";
  if (intent === "getRiderLocation" && facts.location)
    message += " You can follow the blue bike on your map.";
  if (!["DELIVERED", "CANCELLED"].includes(status))
    message +=
      eta_minutes == null
        ? " The arrival estimate is unavailable."
        : " Estimated arrival in " + eta_minutes + " min.";
  return {
    answer: message,
    status,
    eta_minutes,
    delay_reason,
    source,
    tool: intent,
    value,
  };
}
