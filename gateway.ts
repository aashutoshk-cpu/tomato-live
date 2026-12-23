import type { ServerResponse } from "node:http";
import { pool, redis, gpsStores, startup, storeFor } from "./db.ts";
import { snapshot } from "./tracking.ts";

type Viewer = { out: ServerResponse; sub: string; exp: number };
type Topic = {
  id: string;
  clients: Set<Viewer>;
  row?: any;
  rider?: string;
  reload: boolean;
  dirty: boolean;
  running: boolean;
  frame?: string;
  timer?: NodeJS.Timeout;
  stale?: NodeJS.Timeout;
  watch: number;
};
const topics = new Map<string, Topic>();
const riders = new Map<string, Set<Topic>>();
const users = new Map<string, number>();
let streams = 0,
  peak = 0,
  frames = 0,
  reads = 0;
const events = Array<number>(10).fill(0);
let slot = 0;
const demo = process.env.LOCAL_DEMO === "true";
let render: (row: any) => any;
let listening = false;
const feeds = gpsStores.map((store) => store.duplicate());
const feedsReady = () => feeds.every((client) => client.isReady);

function bind(t: Topic, rider?: string) {
  if (t.rider === rider) return;
  if (t.rider) {
    const old = riders.get(t.rider);
    old?.delete(t);
    if (!old?.size) riders.delete(t.rider);
  }
  t.rider = rider;
  if (rider) {
    if (!riders.has(rider)) riders.set(rider, new Set());
    riders.get(rider)!.add(t);
  }
}
function discard(t: Topic) {
  if (t.clients.size || topics.get(t.id) !== t) return;
  topics.delete(t.id);
  clearTimeout(t.timer);
  clearTimeout(t.stale);
  bind(t);
}
function close(t: Topic) {
  for (const c of t.clients) c.out.end();
}
function write(c: Viewer, frame: string) {
  if (c.out.destroyed || c.out.writableEnded) return;
  if (c.exp <= Date.now() / 1000) {
    c.out.end();
    return;
  }
  // Bound slow consumers without dropping a single large route snapshot.
  if (c.out.writableNeedDrain) {
    c.out.destroy();
    return;
  }
  c.out.write(frame);
  if (frame.startsWith("event:")) {
    frames++;
    events[slot]++;
  }
}
function invalidate(t: Topic, reload = false, delay = 0) {
  if (topics.get(t.id) !== t) return;
  t.reload ||= reload;
  t.dirty = true;
  if (t.running || t.timer || !t.clients.size) return;
  t.timer = setTimeout(() => {
    t.timer = undefined;
    void flush(t).catch(() => close(t));
  }, delay);
}
async function flush(t: Topic) {
  t.running = true;
  try {
    while (t.dirty && t.clients.size && topics.get(t.id) === t) {
      t.dirty = false;
      if (t.reload || !t.row) {
        t.reload = false;
        reads++;
        t.row = (
          await pool.query("SELECT * FROM summary WHERE id=$1", [t.id])
        ).rows[0];
        if (!t.row) {
          close(t);
          return;
        }
      }
      if (topics.get(t.id) !== t) return;
      const order = render(t.row);
      bind(t, order.rider_id);
      const data = await snapshot(order, t.row);
      if (topics.get(t.id) !== t || t.reload) continue;
      clearTimeout(t.stale);
      if (data.location) {
        t.stale = setTimeout(
          () => invalidate(t),
          Math.max(1, data.location.seen + 60001 - Date.now()),
        );
      }
      if (demo && data.traffic && Date.now() - t.watch > 5000) {
        t.watch = Date.now();
        await redis.set("demo:watch:" + t.id, data.rider_id, { EX: 12 });
      }
      const frame =
        "event: order.snapshot\ndata: " + JSON.stringify(data) + "\n\n";
      if (frame !== t.frame) {
        t.frame = frame;
        for (const c of t.clients) write(c, frame);
      }
      if (["DELIVERED", "CANCELLED"].includes(data.status)) {
        close(t);
        return;
      }
    }
  } finally {
    t.running = false;
  }
}

// Register before authorization so a concurrent commit cannot fall between
// the initial SELECT and activation of the subscription.
export async function subscribe(
  id: string,
  user: any,
  reply: any,
  authorize: () => Promise<any>,
) {
  let t = topics.get(id);
  if (!t) {
    t = {
      id,
      clients: new Set(),
      dirty: false,
      reload: false,
      running: false,
      watch: 0,
    };
    topics.set(id, t);
  }
  let row;
  try {
    row = await authorize();
  } catch (e) {
    discard(t);
    throw e;
  }
  if (topics.get(id) !== t) return subscribe(id, user, reply, authorize);
  const out: ServerResponse = reply.raw;
  if (out.destroyed) {
    discard(t);
    return;
  }
  if (!listening) {
    discard(t);
    throw Object.assign(Error("Tracking reconnecting"), { statusCode: 503 });
  }
  t.row ??= row;
  reply.hijack();
  out.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    "X-Accel-Buffering": "no",
  });
  const c = { out, sub: user.sub, exp: user.exp };
  t.clients.add(c);
  users.set(c.sub, (users.get(c.sub) || 0) + 1);
  peak = Math.max(peak, ++streams);
  out.once("close", () => {
    t.clients.delete(c);
    streams--;
    const left = users.get(c.sub)! - 1;
    if (left) users.set(c.sub, left);
    else users.delete(c.sub);
    discard(t);
  });
  if (t.frame && !t.reload) write(c, t.frame);
  invalidate(t);
}

export async function startGateway(view: (row: any) => any) {
  render = view;
  await Promise.all(
    feeds.map((feed, index) =>
      startup(
        (async () => {
          feed.on("error", () => console.warn("GPS subscriber reconnecting"));
          const refresh = () => {
            for (const topic of topics.values())
              if (topic.rider && storeFor(topic.rider) === gpsStores[index])
                invalidate(topic);
          };
          feed.on("ready", refresh);
          feed.on("reconnecting", refresh);
          await feed.connect();
          // Fleet writes publish the committed UUIDs together.
          await feed.subscribe("tomato:gps", (ids) => {
            for (const id of ids.split(","))
              for (const t of riders.get(id) ?? [])
                invalidate(t, false, demo ? 100 : 0);
          });
          refresh();
        })(),
      ),
    ),
  );
  async function connect() {
    const db = await pool.connect();
    let stopped = false;
    function lost() {
      if (stopped) return;
      stopped = true;
      listening = false;
      db.release(true);
      setTimeout(retry, 1000);
    }
    db.on("error", lost);
    db.on("end", lost);
    db.on("notification", (e) => {
      const t = topics.get(e.payload!);
      if (t) invalidate(t, true);
    });
    try {
      await db.query("LISTEN tomato_order");
    } catch (e) {
      if (!stopped) {
        stopped = true;
        db.release(true);
      }
      throw e;
    }
    listening = true;
    for (const t of topics.values()) invalidate(t, true);
  }
  function retry() {
    void connect().catch(() => setTimeout(retry, 2000));
  }
  await connect();
  let seconds = 0;
  setInterval(() => {
    slot = (slot + 1) % events.length;
    events[slot] = 0;
    if (++seconds % 10) return;
    for (const t of topics.values()) {
      for (const c of t.clients) write(c, ": heartbeat\n\n");
      // Time-based kitchen waits change even with no new location.
      if (
        !t.rider ||
        demo ||
        !feeds[gpsStores.indexOf(storeFor(t.rider))].isReady
      )
        invalidate(t);
    }
  }, 1000).unref();
}
export function concurrency() {
  return {
    streams,
    users: users.size,
    orders: [...topics.values()].filter((t) => t.clients.size).length,
    peak,
    frames,
    reads,
    eventsPerSecond: events.reduce((a, b) => a + b, 0) / 10,
    connected: listening && feedsReady(),
  };
}
let cache: Promise<any> | undefined,
  until = 0;
export async function metrics() {
  if (!cache || Date.now() >= until) {
    until = Date.now() + 2000;
    cache = pool
      .query(
        `SELECT
       count(*) FILTER(WHERE state IS NULL)::int waiting,
       count(*) FILTER(WHERE state='pending')::int pending,
       count(*) FILTER(WHERE state='assigned')::int assigned,
       coalesce(floor(extract(epoch from now()-min(changed) FILTER(WHERE state IS NULL))),0)::int oldest
       FROM summary WHERE status IN ('READY','PICKED_UP')`,
      )
      .then((r) => r.rows[0]);
  }
  return { tracking: concurrency(), dispatch: await cache };
}
