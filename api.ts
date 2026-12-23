import { riderRoute } from "./dispatch-policy.ts";
import { sessionEpoch } from "./fleet-sessions.ts";
import { roster } from "./fleet.ts";
import { riderOffers } from "./offer-reads.ts";
import { profileApi } from "./load-profile.ts";
import { subscribe, startGateway, metrics } from "./gateway.ts";
import { frontend } from "./frontend.ts";
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import swagger from "@fastify/swagger";
import ui from "@fastify/swagger-ui";
import { randomUUID, createHmac, timingSafeEqual } from "node:crypto";
import {
  pool,
  migrate,
  redis,
  connectStores,
  gpsStores,
  boundedRedis,
  transaction,
  ping,
  fleetBatch,
  type FleetFix,
  position,
} from "./db.ts";
import { snapshot, answer } from "./tracking.ts";
const { JWT_SECRET, PAYMENT_WEBHOOK_SECRET, ADMIN_PASSWORD } = process.env;
if (!JWT_SECRET || JWT_SECRET.length < 32 || !PAYMENT_WEBHOOK_SECRET)
  throw Error("Configure secrets");
const app = Fastify({
  ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
});
const gpsReplica =
  process.env.GPS_REPLICA === "1" && process.env.ISOLATED_LOAD === "1";
const profile = process.env.ISOLATED_LOAD === "1" ? profileApi(app) : undefined;
await app.register(jwt, {
  secret: JWT_SECRET,
  verify: { cache: 16384, cacheTTL: 30000 },
});
await app.register(swagger, {
  openapi: {
    info: { title: "Tomato Live", version: "1.0" },
    components: {
      securitySchemes: { jwt: { type: "http", scheme: "bearer" } },
    },
  },
});
await app.register(ui, { routePrefix: "/docs" });
if (process.env.LOCAL_DEMO === "true") frontend(app);
else app.get("/", (_, r) => r.redirect("/docs"));
app.get("/health", async (_, reply) => {
  await pool.query(
    "select 'actors'::regclass, 'orders'::regclass, 'offers'::regclass, 'summary'::regclass",
  );
  const probes = await Promise.allSettled(
    gpsStores.map((store) => boundedRedis(store.ping())),
  );
  const unavailable = probes.filter(
    (result) => result.status === "rejected",
  ).length;
  if (unavailable === gpsStores.length) reply.code(503);
  return { ok: !unavailable, gpsShards: gpsStores.length, unavailable };
});
function check(
  ok: unknown,
  statusCode = 409,
  code = "INVALID_TRANSITION",
): asserts ok {
  if (!ok) throw Object.assign(Error(code), { statusCode, code });
}
app.setErrorHandler((e: any, q, r) => {
  const status = e.statusCode || (e.code === "23505" ? 409 : 500);
  if (status >= 500) console.error(e);
  if (status === 429)
    r.header("Retry-After", Math.ceil((60000 - (Date.now() % 60000)) / 1000));
  r.code(status).send({
    error: {
      code:
        status >= 500
          ? "INTERNAL"
          : status === 400
            ? "INVALID_REQUEST"
            : status === 401
              ? "UNAUTHORIZED"
              : e.code === "23505"
                ? "REPLAY"
                : e.code,
      message:
        status >= 500
          ? "Service error"
          : e.validation
            ? e.message
            : status === 409
              ? "Conflict"
              : e.message,
      request_id: q.id,
    },
  });
});
const string = { type: "string", minLength: 1, maxLength: 500 },
  uuid = { ...string, format: "uuid" };
const integer = (minimum = 1, maximum = 1000) => ({
  type: "integer",
  minimum,
  maximum,
});
const obj = (properties: any, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const coords = {
  lat: { type: "number", minimum: -85, maximum: 85 },
  lng: { type: "number", minimum: -180, maximum: 180 },
};
const point = obj(coords);
const token = (sub: string, role: string) =>
  app.jwt.sign({ sub, role }, { expiresIn: "12h" });
function route(
  path: string,
  body: any,
  roles: string[],
  handler: (q: any, r: any) => any,
  limit = 0,
) {
  const params = Object.fromEntries(
    [...path.matchAll(/:(\w+)/g)].map((m) => [m[1], uuid]),
  );
  const headers =
    path === "orders"
      ? { "idempotency-key": string }
      : path === "payments/webhook"
        ? { "x-signature": string }
        : null;
  app.route({
    method: body ? "POST" : "GET",
    url: "/api/" + path,
    schema: {
      security: roles.length ? [{ jwt: [] }] : [],
      ...(Object.keys(params).length ? { params: obj(params) } : {}),
      ...(body && body !== true ? { body } : {}),
      ...(headers
        ? { headers: { ...obj(headers), additionalProperties: true } }
        : {}),
    },
    preHandler: async (q) => {
      if (roles.length) {
        let actor: { sub: string; role: string };
        if (path === "riders/:id/location" || path === "riders/:id/offers") {
          // Static signing secret. Use the same registered verifier without
          // the async secret lookup and preliminary token decode.
          const bearer = /^Bearer ([^ ]+)$/i.exec(
            q.headers.authorization ?? "",
          );
          check(bearer, 401, "UNAUTHORIZED");
          try {
            actor = app.jwt.verify(bearer[1]);
          } catch {
            throw Object.assign(Error("Invalid token"), { statusCode: 401 });
          }
          q.user = actor;
        } else actor = await q.jwtVerify<{ sub: string; role: string }>();
        check(
          roles.includes(actor.role) &&
            (!path.startsWith("riders/") || actor.sub === (q.params as any).id),
          403,
          "FORBIDDEN",
        );
      }
      if (limit) {
        const key =
          path +
          ":" +
          ((q.user as any)?.sub || q.ip) +
          ":" +
          Math.floor(Date.now() / 60000);
        check(
          Number(
            await boundedRedis(
              redis.eval(
                "local n=redis.call('INCR',KEYS[1]) if n==1 then redis.call('EXPIRE',KEYS[1],65) end return n",
                { keys: [key] },
              ),
            ),
          ) <= limit,
          429,
          "RATE_LIMIT",
        );
      }
    },
    handler,
  });
}
route(
  "auth/login",
  obj({ password: string }),
  [],
  async (q) => {
    check(ADMIN_PASSWORD && q.body.password === ADMIN_PASSWORD, 401);
    return { token: token("admin", "admin") };
  },
  10,
);
if (process.env.EVAL_ENABLED === "true")
  route(
    "eval/actors",
    obj({
      customers: integer(0),
      restaurants: integer(0),
      riders: integer(0),
      near: point,
      rider_capacity: integer(1, 10),
    }),
    [],
    (q) =>
      transaction(async (db) => {
        const result: any = {};
        for (const role of ["customer", "restaurant", "rider"]) {
          const { near, rider_capacity } = q.body;
          const { rows } = await db.query(
            "insert into actors(role,lat,lng,capacity) select $1,$2,$3,$4 from generate_series(1,$5::int) returning id,capacity",
            [
              role,
              near.lat,
              near.lng,
              role === "rider" ? rider_capacity : null,
              q.body[role + "s"],
            ],
          );
          result[role + "s"] = rows.map(({ id, capacity }) => ({
            id,
            token: token(id, role),
            ...(capacity ? { capacity } : {}),
          }));
        }
        return result;
      }),
    30,
  );
const customer = ["customer"],
  rider = ["rider"],
  all = ["restaurant", "customer", "rider", "admin"];
function view(o: any) {
  return {
    id: o.id,
    total: o.total,
    currency: "INR",
    status: o.status,
    payment_status: o.refund_requested
      ? "REFUND_REQUESTED"
      : o.payment_id
        ? "SUCCEEDED"
        : "PENDING",
    dispatch_status:
      o.status === "READY"
        ? ({ assigned: "ASSIGNED", pending: "OFFERED" } as any)[o.state] ||
          "SEARCHING"
        : o.status === "PICKED_UP"
          ? "IN_TRANSIT"
          : o.status === "DELIVERED"
            ? "COMPLETED"
            : "NOT_STARTED",
    rider_id: o.state === "assigned" ? o.rider_id : null,
  };
}
async function read(id: string, user: any, db: any = pool) {
  const o = (await db.query("select * from summary where id=$1", [id])).rows[0];
  check(o, 404, "ORDER_NOT_FOUND");
  check(
    user.role === "admin" ||
      ((user.role !== "rider" || o.state === "assigned") &&
        o[user.role + "_id"] === user.sub),
    403,
    "FORBIDDEN",
  );
  return o;
}
route(
  "orders",
  obj({
    restaurant_id: uuid,
    items: {
      type: "array",
      minItems: 1,
      maxItems: 20,
      items: obj({ item_id: { enum: ["meal_1"] }, quantity: integer(1, 100) }),
    },
    dropoff: point,
  }),
  customer,
  async (q, r) => {
    const b = q.body,
      total = b.items.reduce((s: number, i: any) => s + 45000 * i.quantity, 0);
    const start = profile?.start();
    profile?.queue();
    const { rows } = await pool.query(
      `insert into orders(customer_id,restaurant_id,request,idem,total)
 select $1,id,$2,$3,$4 from actors where id=$5 and role='restaurant'
 on conflict(customer_id,idem) do update set idem=excluded.idem where orders.request=excluded.request returning id,total`,
      [q.user.sub, b, q.headers["idempotency-key"], total, b.restaurant_id],
    );
    profile?.end("createSql", start!);
    check(rows.length, 409, "INVALID_RESTAURANT_OR_KEY_CONFLICT");
    r.code(201);
    return view({ ...rows[0], status: "PLACED" });
  },
  150,
);
route("orders/:id", null, all, async (q) =>
  view(await read(q.params.id, q.user)),
);
route(
  "orders/:id/status",
  obj(
    {
      status: {
        enum: ["ACCEPTED", "READY", "PICKED_UP", "DELIVERED", "CANCELLED"],
      },
      reason: string,
    },
    ["status"],
  ),
  all,
  (q) =>
    transaction(async (db) => {
      const { id } = q.params,
        s = q.body.status,
        role = q.user.role;
      await db.query("select id from orders where id=$1 for update", [id]);
      const o = await read(id, q.user, db);
      if (s === "CANCELLED") {
        check(["PLACED", "ACCEPTED", "READY"].includes(o.status));
        check(
          role === "admin" ||
            (role === "customer" && o.status === "PLACED") ||
            (role === "restaurant" && o.status !== "READY"),
          403,
          "FORBIDDEN",
        );
      } else {
        check(
          role === (["READY", "ACCEPTED"].includes(s) ? "restaurant" : "rider"),
          403,
          "FORBIDDEN",
        );
        check(
          (
            {
              PLACED: "ACCEPTED",
              ACCEPTED: "READY",
              READY: "PICKED_UP",
              PICKED_UP: "DELIVERED",
            } as any
          )[o.status] === s,
        );
        check(o.payment_id, 409, "PAYMENT_REQUIRED");
      }
      if (["CANCELLED", "DELIVERED"].includes(s))
        await db.query(
          "update offers set state='released' where order_id=$1 and state in ('pending','assigned')",
          [id],
        );
      await db.query(
        "update orders set status=$2, changed=now(),due=case when $2='READY' then now() end,refund_requested=($2='CANCELLED' and payment_id is not null) where id=$1",
        [id, s],
      );
      return view(
        (await db.query("select * from summary where id=$1", [id])).rows[0],
      );
    }),
);
app.removeContentTypeParser("application/json");
app.addContentTypeParser(
  "application/json",
  { parseAs: "buffer" },
  (q, b, done) => {
    try {
      (q as any).rawBody = b;
      done(null, JSON.parse(b.toString()));
    } catch {
      done(Object.assign(Error("Invalid JSON"), { statusCode: 400 }));
    }
  },
);
route(
  "payments/webhook",
  obj({
    id: string,
    type: { enum: ["payment.succeeded"] },
    data: obj({ order_id: uuid, amount: integer(1, 2147483647) }),
  }),
  [],
  async (q) => {
    const m = /^t=(\d{10}),v1=([a-fA-F0-9]{64})$/.exec(
      q.headers["x-signature"],
    );
    check(
      m &&
        Math.abs(Date.now() / 1000 - Number(m[1])) <= 300 &&
        timingSafeEqual(
          Buffer.from(m[2], "hex"),
          createHmac("sha256", PAYMENT_WEBHOOK_SECRET!)
            .update(m[1] + ".")
            .update(q.rawBody)
            .digest(),
        ),
      401,
    );
    const { order_id, amount } = q.body.data;
    const result = await pool.query(
      "update orders set payment_id=$1,refund_requested=status='CANCELLED' where id=$2 and total=$3 and payment_id is null",
      [q.body.id, order_id, amount],
    );
    check(result.rowCount, 409, "PAYMENT_CONFLICT");
    return { received: true };
  },
);
// Isolated fleet gateway. Bind a short-lived group to verified rider IDs
// in order. Coordinates never enter the enrollment request.
if (gpsReplica) {
  const fleet = ["fleet"];
  const list = (items: object) => ({
    type: "array",
    minItems: 1,
    maxItems: 100,
    items,
  });
  route(
    "fleet/enroll",
    obj({ members: list(obj({ id: uuid, token: string })) }),
    fleet,
    async (q) => {
      const members: { id: string; token: string }[] = q.body.members;
      check(Number.isFinite(q.user.exp), 403, "FORBIDDEN");
      const seen = new Set<string>();
      let expires = Math.min(q.user.exp * 1000, Date.now() + 900000);
      for (const member of members) {
        let actor: { role: string; sub: string; exp: number };
        try {
          actor = app.jwt.verify(member.token);
        } catch {
          throw Object.assign(Error("Invalid token"), { statusCode: 401 });
        }
        check(
          actor.role === "rider" &&
            actor.sub === member.id &&
            Number.isFinite(actor.exp),
          403,
          "FORBIDDEN",
        );
        check(!seen.has(member.id), 400, "DUPLICATE_RIDER");
        seen.add(member.id);
        expires = Math.min(expires, actor.exp * 1000);
      }
      check(roster(members) === q.user.scope, 403, "FORBIDDEN");
      // Rotate on re-enrollment. Revocation retires this grant across replicas.
      const result = await pool.query(
        `INSERT INTO fleet_sessions(service,scope,session,expires)
      VALUES($1,$2,$3,$4) ON CONFLICT(service) DO UPDATE SET
      session=excluded.session,epoch=DEFAULT,expires=excluded.expires
      WHERE NOT fleet_sessions.revoked AND fleet_sessions.scope=excluded.scope RETURNING session`,
        [q.user.sub, q.user.scope, randomUUID(), new Date(expires)],
      );
      check(result.rowCount, 403, "FORBIDDEN");
      return result.rows[0];
    },
  );
  route("fleet/revoke", obj({ session: uuid }), fleet, async (q) => {
    const result = await pool.query(
      "UPDATE fleet_sessions SET revoked=true WHERE session=$1 AND service=$2 AND scope=$3",
      [q.body.session, q.user.sub, q.user.scope],
    );
    check(result.rowCount, 403, "FORBIDDEN");
    return { revoked: true };
  });
  const ordering = {
    sequence: integer(1, 2147483647),
    timestamp: { ...string, format: "date-time" },
  };
  const pointFields = { id: uuid, ...coords };
  route(
    "fleet/locations",
    {
      oneOf: [
        obj({
          session: uuid,
          fixes: list(obj({ ...pointFields, ...ordering })),
        }),
        obj({ session: uuid, points: list(obj(pointFields)), ...ordering }),
      ],
    },
    fleet,
    async (q) => {
      const validated = performance.now();
      // A synchronized wave can encode its source time and sequence once.
      const fixes: FleetFix[] =
        q.body.fixes ??
        q.body.points.map(
          ({ id, lat, lng }: Pick<FleetFix, "id" | "lat" | "lng">) => ({
            id,
            lat,
            lng,
            sequence: q.body.sequence,
            timestamp: q.body.timestamp,
          }),
        );
      check(roster(fixes) === q.user.scope, 403, "FORBIDDEN");
      const lookup = await sessionEpoch(
        q.body.session,
        q.user.sub,
        q.user.scope,
      );
      check(lookup, 403, "FORBIDDEN");
      const authorized = performance.now();
      const acks = await fleetBatch(fixes, lookup.epoch);
      return {
        acks,
        queueMs: lookup.queueMs,
        queryMs: lookup.queryMs,
        lookupSize: lookup.size,
        validateMs: validated - q.gpsArrival,
        sessionMs: authorized - validated,
        serverMs: performance.now() - q.gpsArrival,
      };
    },
  );
}
route(
  "riders/:id/location",
  obj(
    {
      ...coords,
      timestamp: { ...string, format: "date-time" },
      heading: integer(0, 360),
      speed: { type: "number", minimum: 0 },
    },
    ["lat", "lng"],
  ),
  rider,
  // GPS rate limiting shares the atomic location write.
  async (q, r) => {
    const start = profile?.start();
    const updated = await ping(q.user.sub, q.body);
    if (gpsReplica)
      return {
        updated,
        serverMs: performance.now() - q.gpsArrival,
        redisMs: performance.now() - start!,
      };
    profile?.end("gpsRedis", start!);
    return { updated };
  },
);
route("riders/:id/route", null, rider, async (q) => {
  const id = q.user.sub;
  const { rows } = await pool.query(
    `select o.id,o.restaurant_id,o.status,o.request,a.lat,a.lng
    from offers f join orders o on o.id=f.order_id join actors a on a.id=o.restaurant_id
    where f.rider_id=$1 and f.state='assigned' and o.status in ('READY','PICKED_UP')
    order by (o.status='PICKED_UP') desc,f.created,o.id`,
    [id],
  );
  return riderRoute(
    rows,
    await position(id),
    process.env.BATCH_ROUTES !== "false",
  );
});
route("riders/:id/offers", null, rider, async (q) => ({
  offers: await riderOffers(q.user.sub),
}));
route(
  "riders/:id/offers/:offerId/accept",
  true,
  rider,
  (q) =>
    transaction(async (db) => {
      const { id, offerId } = q.params;
      const o = (
        await db.query(
          "select o.id,o.status from orders o join offers f on f.order_id=o.id where f.id=$1 and f.rider_id=$2 for update of o",
          [offerId, id],
        )
      ).rows[0];
      check(o, 404, "UNKNOWN_OFFER");
      check(o.status === "READY" && (await position(id)), 409, "UNAVAILABLE");
      check(
        (
          await db.query(
            "update offers set state='assigned' where id=$1 and state='pending' and expires>clock_timestamp()",
            [offerId],
          )
        ).rowCount,
        409,
        "OFFER_EXPIRED_OR_CLOSED",
      );
      await db.query("update orders set due=null where id=$1", [o.id]);
      return view(await read(o.id, q.user, db));
    }),
  120,
);
async function facts(id: string, user: any) {
  const o = await read(id, user);
  return snapshot(view(o), o);
}
route("orders/:id/track", null, ["customer", "admin"], async (q, r) => {
  return subscribe(q.params.id, q.user, r, () => read(q.params.id, q.user));
});
route("admin/metrics", null, ["admin"], async () => ({
  ...(await metrics()),
  profile: profile?.summary(),
}));
route(
  "support/ask",
  obj({ order_id: uuid, question: string }),
  customer,
  async (q) => answer(q.body.question, await facts(q.body.order_id, q.user)),
  15,
);
route("admin/delays", null, ["admin"], async () => {
  const { rows } = await pool.query(
    "select * from summary where status not in ('DELIVERED','CANCELLED') order by changed limit 500",
  );
  return (await Promise.all(rows.map((o) => snapshot(view(o), o)))).filter(
    (o) => o.delay_reason,
  );
});
if (process.env.EMBED_WORKER === "true") await migrate();
await connectStores();
if (!(profile && process.env.GPS_REPLICA === "1")) await startGateway(view);
if (profile && process.env.GPS_REPLICA === "1")
  app.server.keepAliveTimeout = 30000;
await app.listen({
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || "127.0.0.1",
});

if (process.send && process.env.ISOLATED_LOAD === "1")
  process.send({ port: app.server.address()?.valueOf() });

// Single-service hosting shares the existing database and Redis connections.
if (process.env.EMBED_WORKER === "true") {
  const { runWorker } = await import("./worker.ts");
  await runWorker();
}
