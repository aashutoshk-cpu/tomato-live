import type { BatchTrace } from "./load-latency.ts";
import { grant, fleetRequest } from "./fleet.ts";
import { pipeline } from "./gps-pipeline.ts";
import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { near } from "./client.ts";
import { riderRequest } from "./rider-http.ts";

type Rider = { id: string; token: string };
type Sample = {
  gps: number[];
  scheduled: number[];
  socket: number[];
  server: number[];
  redis: number[];
  validate?: number[];
  session?: number[];
  traces?: BatchTrace[];
  failures: number;
};
type Shard = {
  riders: Rider[];
  offset: number;
  spread: boolean;
  piped?: boolean;
  grouped?: boolean;
  grants?: string[];
};

export function partition(
  riders: Rider[],
  count: number,
  spread: boolean,
): Shard[] {
  return Array.from({ length: count }, (_, i) => {
    const offset = Math.floor((i * riders.length) / count);
    return {
      offset,
      riders: riders.slice(
        offset,
        Math.floor(((i + 1) * riders.length) / count),
      ),
      spread,
    };
  });
}
const now = () => performance.timeOrigin + performance.now();
async function wave(
  { riders, offset, spread }: Shard,
  due: number,
  step: number,
) {
  const out: Sample = {
    gps: [],
    scheduled: [],
    socket: [],
    server: [],
    redis: [],
    failures: 0,
  };
  const requests: Promise<void>[] = [];
  async function send(i: number, scheduled: number) {
    const actor = riders[i],
      angle = offset + i + step;
    const start = now();
    try {
      let socketWait = 0;
      const response = await riderRequest(
        "http://127.0.0.1:" +
          process.env.PORT +
          "/api/riders/" +
          actor.id +
          "/location",
        actor.token,
        {
          lat: near.lat + 0.006 * Math.sin(angle),
          lng: near.lng + 0.006 * Math.cos(angle),
        },
        () => {
          socketWait = now() - start;
        },
      );
      const end = now();
      if (
        !response.updated ||
        !Number.isFinite(response.serverMs) ||
        !Number.isFinite(response.redisMs)
      )
        throw Error("Missing GPS acknowledgement");
      out.gps.push(end - start);
      out.scheduled.push(end - scheduled);
      out.socket.push(socketWait);
      out.server.push(response.serverMs);
      out.redis.push(response.redisMs);
    } catch {
      out.failures++;
    }
  }
  // Keep each rider on the same phase across every five-second interval.
  const slots = spread ? 100 : 1;
  for (let slot = 0; slot < slots; slot++) {
    const scheduled = due + (slot * 5000) / slots;
    while (scheduled > now()) await sleep(Math.ceil(scheduled - now()));
    for (let i = slot; i < riders.length; i += slots)
      requests.push(send(i, scheduled));
  }
  await Promise.all(requests);
  return out;
}
async function enroll(riders: Rider[], grants: string[]) {
  return Promise.all(
    Array.from({ length: Math.ceil(riders.length / 100) }, async (_, index) => {
      const members = riders
        .slice(index * 100, index * 100 + 100)
        .map(({ id, token }) => ({ id, token }));
      const result = await fleetRequest("enroll", grants[index], { members });
      if (!result.session) throw Error("Missing fleet session");
      // Reuse the roster between waves. Every coordinate is computed after
      // the shared deadline and stays unchanged until retries finish.
      const points = members.map(({ id }) => ({ id, lat: 0, lng: 0 }));
      return {
        session: result.session as string,
        token: grants[index],
        points,
      };
    }),
  );
}
// Limit outstanding writes per generator, not the rider count or frequency.
// A freed slot immediately admits the next batch. All slots use the same
// scheduled time, including the waiting batches.
// A typical 10k shard has 17 rosters. Avoid serializing three groups
// of responses before the last request can get onto the wire.
export const fleetConcurrency = 20;
export async function sendGroups(
  count: number,
  send: (index: number) => Promise<void>,
) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(count, fleetConcurrency) }, async () => {
      while (next < count) await send(next++);
    }),
  );
}
async function groupedWave(
  sessions: Awaited<ReturnType<typeof enroll>>,
  { offset }: Shard,
  due: number,
  step: number,
) {
  const out: Sample = {
    gps: [],
    scheduled: [],
    server: [],
    socket: [],
    redis: [],
    failures: 0,
  };
  const start = now();
  const traces: BatchTrace[] = [];
  out.traces = traces;
  const timestamp = new Date(due).toISOString(),
    sequence = step * 2 + 1;
  async function send(index: number) {
    const { points: fixes, token, session } = sessions[index / 100];
    for (let i = 0; i < fixes.length; i++) {
      const angle = offset + index + i + step;
      fixes[i].lat = near.lat + 0.006 * Math.sin(angle);
      fixes[i].lng = near.lng + 0.006 * Math.cos(angle);
    }
    let socket = 0;
    const reply = await fleetRequest(
      "locations",
      token,
      {
        points: fixes,
        sequence,
        timestamp,
        session,
      },
      () => {
        socket = now() - start;
      },
    );
    if (reply.acks?.length !== fixes.length || !Number.isFinite(reply.serverMs))
      throw Error("Incomplete fleet acknowledgement");
    traces.push({
      from: out.scheduled.length,
      startMs: start - due,
      socketMs: socket,
      retries: reply.retries,
      queueMs: reply.queueMs,
      queryMs: reply.queryMs,
      lookupSize: reply.lookupSize,
    });
    for (const [i, fix] of fixes.entries()) {
      const ack = reply.acks[i];
      if (
        ack.id !== fix.id ||
        ack.sequence !== sequence ||
        ack.updated !== true ||
        !Number.isFinite(ack.redisMs)
      )
        throw Error("Missing rider acknowledgement");
      const end = now();
      out.gps.push(end - start);
      out.scheduled.push(end - due);
      (out.validate ??= []).push(reply.validateMs);
      (out.session ??= []).push(reply.sessionMs);
      out.server.push(reply.serverMs);
      out.redis.push(ack.redisMs);
      out.socket.push(socket);
    }
  }
  await sendGroups(sessions.length, (group) => send(group * 100));
  return out;
}
if (import.meta.main) {
  if (!process.send || !process.env.PORT) throw Error("Requires local runner");
  process.once("disconnect", () => process.exit());
  process.once("message", async (shard: Shard) => {
    let sessions = shard.grouped
      ? await enroll(shard.riders, shard.grants!)
      : [];
    const run = shard.grouped
      ? (due: number, step: number) => groupedWave(sessions, shard, due, step)
      : shard.piped
        ? await pipeline(Number(process.env.PORT), shard.riders, shard.offset)
        : null;
    process.on(
      "message",
      async (msg: { due: number; step: number } | { renew: string[] }) => {
        if ("renew" in msg) {
          const fresh = await enroll(shard.riders, msg.renew);
          await Promise.all(
            sessions.map(({ token, session }) =>
              fleetRequest("revoke", token, { session }),
            ),
          );
          sessions = fresh;
          process.send?.("renewed");
          return;
        }
        const { due, step } = msg;
        while (due > now()) await sleep(Math.ceil(due - now()));
        process.send?.(await (run ? run(due, step) : wave(shard, due, step)));
      },
    );
    process.send?.("ready");
  });
}

async function exchange(child: ChildProcess, message: object) {
  const ac = new AbortController();
  try {
    const opts = { signal: ac.signal };
    const receipt = Promise.race([
      once(child, "message", opts).then(([data]) => data),
      once(child, "exit", opts).then(() => {
        throw Error("GPS generator stopped");
      }),
    ]);
    child.send(message);
    return await receipt;
  } finally {
    ac.abort();
  }
}
export function byStore(riders: Rider[], count: number): Shard[] {
  const groups = Array.from({ length: count }, () => [] as Rider[]);
  for (const actor of riders)
    groups[parseInt(actor.id.slice(0, 2), 16) % count].push(actor);
  let offset = 0;
  return groups.map((group) => {
    const shard = { riders: group, offset, spread: false };
    offset += group.length;
    return shard;
  });
}
export async function generators(
  riders: Rider[],
  ports: string[],
  spread: boolean,
  piped = false,
  grouped = false,
) {
  if (!ports.length || process.env.ISOLATED_LOAD !== "1")
    throw Error("Requires isolated GPS ports");
  const shards = grouped
    ? byStore(riders, ports.length)
    : partition(riders, ports.length, spread);
  const children = ports.map((port, i) =>
    fork("gps-generators.ts", [], {
      env: {
        PORT: port,
        BACKUP_PORT: ports[(i + 1) % ports.length],
        PATH: process.env.PATH,
      },
      execArgv: [],
      serialization: "advanced",
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    }),
  );
  const stop = () => {
    for (const child of children) child.kill();
  };
  const grantsFor = (shard: Shard) =>
    Array.from({ length: Math.ceil(shard.riders.length / 100) }, (_, j) =>
      grant(shard.riders.slice(j * 100, j * 100 + 100)),
    );
  try {
    await Promise.all(
      shards.map((shard, i) =>
        exchange(children[i], {
          ...shard,
          piped,
          grouped,
          grants: grouped ? grantsFor(shard) : undefined,
        }),
      ),
    );
  } catch (e) {
    stop();
    throw e;
  }
  return {
    stop,
    renew: async () => {
      if (!grouped) throw Error("Fleet grant required");
      await Promise.all(
        children.map(async (child, i) => {
          if (
            (await exchange(child, { renew: grantsFor(shards[i]) })) !==
            "renewed"
          )
            throw Error("Fleet rotation failed");
        }),
      );
    },
    count: children.length,
    posts: grouped
      ? shards.reduce((n, s) => n + Math.ceil(s.riders.length / 100), 0)
      : riders.length,
    run: (due: number, step: number): Promise<Sample[]> =>
      Promise.all(children.map((c) => exchange(c, { due, step }))),
  };
}
