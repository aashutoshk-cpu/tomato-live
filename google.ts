import { redis } from "./db.ts";
export const enabled = process.env.GOOGLE_MAPS_ENABLED === "true";
if (
  enabled &&
  (!process.env.GOOGLE_MAPS_BROWSER_KEY ||
    !process.env.GOOGLE_ROUTES_SERVER_KEY)
)
  throw Error("Both Google Maps keys are required");
type Point = { lat: number; lng: number };
type Pair = [number, number];
const waypoint = ({ lat, lng }: Point) => ({
  location: { latLng: { latitude: lat, longitude: lng } },
});
export function parseLeg(leg: any) {
  const seconds = Number(leg.duration?.replace(/s$/, ""));
  const path: Pair[] = leg.polyline.geoJsonLinestring.coordinates.map(
    ([lng, lat]: number[]) => [lat, lng],
  );
  if (
    !Number.isFinite(seconds) ||
    seconds < 0 ||
    path.length < 2 ||
    path.some((p) => !p.every(Number.isFinite))
  )
    throw Error("Invalid route");
  const lengths = [0];
  for (let i = 1; i < path.length; i++) {
    const [y, x] = path[i - 1],
      [b, a] = path[i];
    lengths.push(
      lengths[i - 1] +
        Math.hypot(b - y, (a - x) * Math.cos((y * Math.PI) / 180)),
    );
  }
  return { seconds, path, lengths };
}
export function sample(leg: ReturnType<typeof parseLeg>, elapsed: number) {
  const { seconds, path, lengths } = leg;
  const remaining = Math.max(0, seconds - elapsed);
  const d = lengths.at(-1)! * (seconds ? 1 - remaining / seconds : 1);
  let i = 1;
  while (i < path.length - 1 && lengths[i] <= d) i++;
  const [y, x] = path[i - 1],
    [b, a] = path[i];
  const f = (d - lengths[i - 1]) / (lengths[i] - lengths[i - 1] || 1);
  return {
    lat: y + (b - y) * f,
    lng: x + (a - x) * f,
    heading:
      (Math.round((Math.atan2(a - x, b - y) * 180) / Math.PI) + 360) % 360,
    remaining,
    index: i,
  };
}
export async function compute(
  origin: Point,
  pickup: Point | null,
  dropoff: Point,
  key: string,
) {
  const res = await fetch(
    "https://routes.googleapis.com/directions/v2:computeRoutes",
    {
      method: "POST",
      signal: AbortSignal.timeout(3500),
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": key,
        "X-Goog-FieldMask":
          "routes.legs.duration,routes.legs.polyline.geoJsonLinestring",
      },
      body: JSON.stringify({
        origin: waypoint(origin),
        intermediates: pickup ? [waypoint(pickup)] : [],
        destination: waypoint(dropoff),
        travelMode: "DRIVE",
        routingPreference: "TRAFFIC_AWARE",
        polylineEncoding: "GEO_JSON_LINESTRING",
        polylineQuality: "HIGH_QUALITY",
      }),
    },
  );
  if (!res.ok) {
    const failure: any = await res.json().catch(() => ({}));
    const reason = failure.error?.details?.[0]?.reason;
    throw Error(
      "Routes HTTP " +
        res.status +
        (typeof reason === "string" && /^[A-Z_]+$/.test(reason)
          ? " " + reason
          : ""),
    );
  }
  const data: any = await res.json();
  if (data.routes?.[0]?.legs?.length !== (pickup ? 2 : 1))
    throw Error("Missing route legs");
  return data.routes[0].legs.map(parseLeg);
}
// Limit connection bursts, and stop attempting Google during persistent denials.
const waiting: Array<() => void> = [];
let active = 0,
  blockedUntil = 0;
async function acquire() {
  if (active >= 6) await new Promise<void>((resolve) => waiting.push(resolve));
  else active++;
}
function release() {
  const next = waiting.shift();
  if (next) next();
  else active--;
}
export const refreshInterval = 300_000;
export function refreshDue(
  now: number,
  lastCheck: number,
  remaining: number,
  attempts: number,
) {
  return attempts < 2 && remaining > 120 && now - lastCheck >= refreshInterval;
}

// One atomic reservation per HTTP attempt. Dispatch can use everything except
// the unspent refresh allowance. Both budgets roll over at midnight UTC.
export const reserveRoute = `
local used = tonumber(redis.call('GET',KEYS[1]) or '0')
local refreshed = tonumber(redis.call('GET',KEYS[2]) or '0')
local total, allowance = tonumber(ARGV[1]), tonumber(ARGV[2])
if used >= total then return 0 end
if ARGV[3]=='refresh' then
  if refreshed >= allowance or redis.call('EXISTS',KEYS[3])==1 then return 0 end
  if tonumber(redis.call('GET',KEYS[4]) or '0') >= 2 then return 0 end
  redis.call('SET',KEYS[3],'1','PX',ARGV[4])
  redis.call('INCR',KEYS[4])
  redis.call('EXPIRE',KEYS[4],172800)
  redis.call('INCR',KEYS[2])
  redis.call('EXPIRE',KEYS[2],172800)
elseif used-refreshed >= total-allowance then return 0 end
redis.call('INCR',KEYS[1])
redis.call('EXPIRE',KEYS[1],172800)
return 1`;

function routeBucket() {
  return "demo:routes:" + new Date().toISOString().slice(0, 10);
}
function routeLimits() {
  const max = Number(process.env.GOOGLE_ROUTES_DAILY_LIMIT || 200);
  const reserve = Number(process.env.GOOGLE_TRAFFIC_DAILY_LIMIT || 12);
  if (!enabled || !Number.isSafeInteger(max) || max < 1)
    return { max: 0, allowance: 0 };
  const allowance =
    Number.isSafeInteger(reserve) && reserve > 0
      ? Math.min(reserve, Math.floor(max / 4))
      : 0;
  return { max, allowance };
}

export async function routeUsage() {
  const bucket = routeBucket();
  const [used, refreshed] = await redis.mGet([bucket, bucket + ":refresh"]);
  const { max, allowance } = routeLimits();
  return {
    enabled,
    limit: max,
    used: Number(used),
    remaining: Math.max(0, max - Number(used)),
    refreshUsed: Number(refreshed),
    refreshLimit: allowance,
  };
}

export async function plan(
  origin: Point,
  pickup: Point | null,
  dropoff: Point,
  refreshOrder?: string,
) {
  const { max, allowance } = routeLimits();
  if (!max) return;
  for (let attempt = 0; attempt < (refreshOrder ? 1 : 2); attempt++) {
    if (attempt)
      await new Promise((r) => setTimeout(r, 600 + Math.random() * 800));
    await acquire();
    try {
      if (Date.now() < blockedUntil) return;
      const bucket = routeBucket();
      const key = "demo:traffic:" + (refreshOrder || "dispatch");
      const n = await redis.eval(reserveRoute, {
        keys: [
          bucket,
          bucket + ":refresh",
          key + ":cooldown",
          key + ":attempts",
        ],
        arguments: [
          String(max),
          String(allowance),
          refreshOrder ? "refresh" : "dispatch",
          String(refreshInterval),
        ],
      });
      if (!n) return;
      return await compute(
        origin,
        pickup,
        dropoff,
        process.env.GOOGLE_ROUTES_SERVER_KEY!,
      );
    } catch (e) {
      const reason = (e as Error).message;
      console.warn("Route request", attempt + 1, reason);
      if (
        /^Routes HTTP 4/.test(reason) &&
        !["Routes HTTP 403 ACCESS_DENIED", "Routes HTTP 429"].includes(reason)
      )
        return;
      if (attempt && reason.startsWith("Routes HTTP 403"))
        blockedUntil = Date.now() + 60000;
    } finally {
      release();
    }
  }
}
