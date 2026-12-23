import { loadMode } from "./load-mode.ts";
import { metrics } from "./gateway.ts";
import { enabled, routeUsage } from "./google.ts";
import type { FastifyInstance } from "fastify";
import { readFileSync } from "node:fs";
import { pool, redis } from "./db.ts";
export function frontend(app: FastifyInstance) {
  loadMode(app);
  const files: Record<string, string> = {
    "/": "web/index.html",
    "/load-test": "web/load.html",
    "/load.js": "web/load.js",
    "/soak.js": "web/soak.js",
    "/soak-metrics.js": "web/soak-metrics.js",
    "/load.css": "web/load.css",
    "/maps.js": "web/maps.js",
    "/ui.js": "web/ui.js",
    "/style.css": "web/style.css",
    "/leaflet.js": "node_modules/leaflet/dist/leaflet.js",
    "/leaflet.css": "node_modules/leaflet/dist/leaflet.css",
    "/icons.js": "node_modules/lucide/dist/umd/lucide.min.js",
    "/inter.woff2":
      "node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
  };
  for (const [url, path] of Object.entries(files)) {
    const type = path.endsWith("css")
      ? "text/css"
      : path.endsWith("js")
        ? "application/javascript"
        : path.endsWith("woff2")
          ? "font/woff2"
          : "text/html";
    app.get(url, (_, reply) => reply.type(type).send(readFileSync(path)));
  }
  app.get("/demo/config", (_, reply) =>
    reply.header("Cache-Control", "no-store").send({
      browserKey: enabled ? process.env.GOOGLE_MAPS_BROWSER_KEY : null,
    }),
  );
  async function loadCity() {
    const raw = await redis.get("demo:city");
    if (!raw) return null;
    const city = JSON.parse(raw);
    const gps = await redis.mGet(city.riders.map((id: string) => "gps:" + id));
    const { rows } = await pool.query(
      "select id,status,rider_id,state,lat,lng,request,customer_id,total,changed from summary where id=any($1)",
      [city.orders.map((o: any) => o.id)],
    );
    const index = new Map(rows.map((o) => [o.id, o]));
    return { city, gps, index, usage: await routeUsage() };
  }
  let cached: ReturnType<typeof loadCity> | undefined,
    expires = 0;
  app.get("/demo/city", async (q, reply) => {
    if (
      !["127.0.0.1", "localhost"].includes(q.hostname) ||
      q.ip !== "127.0.0.1"
    )
      return reply.code(403).send({});
    if (!cached || Date.now() >= expires) {
      cached = loadCity();
      expires = Date.now() + 1000;
    }
    const result = await cached;
    if (!result) return reply.code(503).send({});
    const { city, gps, index, usage } = result;
    reply.header("Cache-Control", "no-store");
    return {
      metrics: await metrics(),
      usage,
      riders: city.riders.map((id: string, i: number) => ({
        id,
        ...JSON.parse(gps[i] || "{}"),
        ...city.routes?.[id],
      })),
      orders: city.orders.map((item: any) => {
        const { customer_id, request, ...o } = index.get(item.id);
        return {
          ...item,
          ...o,
          dropoff: request.dropoff,
          token:
            q.query && (q.query as any).track === item.id
              ? app.jwt.sign(
                  { sub: customer_id, role: "customer" },
                  { expiresIn: "1h" },
                )
              : undefined,
        };
      }),
    };
  });
}
