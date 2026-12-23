// Only fixed phrases from these tables may reach the model.
const stages = new Map([
  ["ACCEPTED", "The kitchen is preparing the meal."],
  ["READY", "The meal is ready and waiting for a rider."],
  ["PICKUP", "The rider is travelling to the restaurant."],
  ["PICKED_UP", "The rider has the meal and is travelling to the customer."],
  ["DELIVERED", "The meal has been delivered."],
]);
const topics = new Map([
  ["getOrderStatus", "What is my order status?"],
  [
    "getDeliveryETA",
    "When will my meal arrive? The app adds the ETA separately.",
  ],
  [
    "classifyDelayReason",
    "Is there a delay? No delay or traffic data is available.",
  ],
  ["getRiderLocation", "Where is my rider? Assigned riders appear on the map."],
]);

// Coalesce concurrent requests and bound spend per warm instance.
const cache = new Map();
let remaining = 20;
async function explain(stage, topic) {
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(5500),
    headers: {
      "content-type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 90,
      system:
        "Answer a simulated food delivery customer warmly in plain English under 30 words. Use only the supplied facts. Never invent times, delays, locations or actions. No greetings or formatting.",
      messages: [
        { role: "user", content: stages.get(stage) + " " + topics.get(topic) },
      ],
    }),
  });
  if (!response.ok) throw Error();
  const data = await response.json();
  const answer = data.content?.[0]?.text?.trim();
  if (!answer || data.stop_reason !== "end_turn" || answer.length > 320)
    throw Error();
  return answer;
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") return res.status(405).end();
  const { stage, topic } = req.query;
  if (!stages.has(stage) || !topics.has(topic)) return res.status(400).end();
  if (!process.env.ANTHROPIC_API_KEY) return res.status(503).end();
  const id = stage + "/" + topic;
  if (!cache.has(id)) {
    if (!remaining) return res.status(429).end();
    remaining--;
    cache.set(id, explain(stage, topic));
  }
  try {
    const answer = await cache.get(id);
    res.setHeader("Cache-Control", "public, max-age=3600, s-maxage=86400");
    return res.status(200).json({ answer });
  } catch {
    cache.delete(id);
    return res.status(503).end();
  }
}
