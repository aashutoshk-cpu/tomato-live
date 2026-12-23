import pg from "pg";
import { readFileSync } from "node:fs";
import { createClient } from "redis";
export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ...(process.env.ISOLATED_LOAD === "1" && process.env.GPS_REPLICA === "1"
    ? { max: 2, idleTimeoutMillis: 0 }
    : {}),
});
const limits = {
  disableOfflineQueue: true,
  commandsQueueMaxLength: 8192,
};
export const redis = createClient(
  process.env.REDIS_SOCKET
    ? { ...limits, socket: { tls: false, path: process.env.REDIS_SOCKET } }
    : { ...limits, url: process.env.REDIS_URL },
);
redis.on("error", (e) => console.error(e.message));
export const gpsStores = [redis];
if (process.env.ISOLATED_LOAD === "1" && process.env.GPS_SOCKETS) {
  for (const path of process.env.GPS_SOCKETS.split(",")) {
    const client = createClient({ ...limits, socket: { tls: false, path } });
    client.on("error", (e) => console.error(e.message));
    gpsStores.push(client);
  }
}
// Bound reply time too. A timed-out write may still commit on the server.
export async function boundedRedis<T>(work: Promise<T>, ms = 250): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(Object.assign(Error("Redis deadline"), { statusCode: 503 })),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
// Keep reconnecting in the background without blocking healthy shards.
export async function startup(connect: Promise<unknown>) {
  if (gpsStores.length === 1) return void (await connect);
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      connect,
      new Promise((resolve) => {
        timer = setTimeout(resolve, 500);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
const bulkStores = new Set<typeof redis>();
export async function connectStores() {
  await Promise.all(
    gpsStores.map(async (store) => {
      await startup(store.connect());
      if (process.env.GPS_REPLICA === "1" && store.isReady) {
        const commands = await boundedRedis(
          store.sendCommand(["COMMAND", "INFO", "MSETEX"]),
        ).catch(() => null);
        if (Array.isArray(commands) && commands[0]) bulkStores.add(store);
      }
    }),
  );
}
export function storeFor(id: string) {
  return gpsStores.length === 1
    ? redis
    : gpsStores[parseInt(id.slice(0, 2), 16) % gpsStores.length];
}
export async function transaction<T>(fn: (db: pg.PoolClient) => Promise<T>) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await fn(db);
    await db.query("COMMIT");
    return result;
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}
export async function migrate() {
  await pool.query(readFileSync("schema.sql", "utf8"));
}
if (import.meta.main) {
  await migrate();
  await pool.end();
}
export async function position(id: string) {
  const raw = await boundedRedis(storeFor(id).get("gps:" + id)).catch(
    () => null,
  );
  if (!raw) return null;
  const p = JSON.parse(raw);
  return Date.now() - p.seen < 60000 ? p : null;
}
const gpsScript = `
local clock=redis.call('TIME')
local now=clock[1]*1000+math.floor(clock[2]/1000)
local results={}
local changed,seenScores={},{}
local oldPositions,oldVersions
local positions,versions={},{}
local bulk = #KEYS==0 and ARGV[3]=='bulk'
local function storePairs(pairs,ttl)
 if bulk then
   local count=#pairs/2
   pairs[#pairs+1]='EX'
   pairs[#pairs+1]=ttl
   redis.call('MSETEX',count,unpack(pairs))
 else
   for i=1,#pairs,2 do redis.call('SET',pairs[i],pairs[i+1],'EX',ttl) end
 end
end
local function write(key,limitKey,id,source,lng,lat,json,received,version,sequence,priorPrefix)
 local time=tonumber(source)
 local epoch,seq=tonumber(version),tonumber(sequence)
 local mark='version:'..key
 local value=source..':'..lng..':'..lat
 if epoch>0 then
   local prior=oldVersions[#results+1]
   -- The normal next sequence needs no pattern match or numeric conversion.
   if prior and (not priorPrefix or string.sub(prior,1,#priorPrefix)~=priorPrefix) then
     local e,s,v=string.match(prior,'^(%d+):(%d+):(.+)$')
     e,s=tonumber(e),tonumber(s)
     if e>epoch or (e==epoch and s>seq) then return 0 end
     if e==epoch and s==seq then return v==value and 2 or -2 end
   end
 end
 local count=redis.call('INCR',limitKey)
 if count==1 then redis.call('EXPIRE',limitKey,65) end
 if count>60 then return -1 end
 local seen=epoch>0 and now or tonumber(received)
 if time<seen-60000 or time>seen+5000 then return 0 end
 local old
 if epoch>0 then old=oldPositions[#results+1] else old=redis.call('GET',key) end
 if old then
   local previous=tonumber(string.match(old,'^{"time":(%d+),')) or cjson.decode(old).time
   if previous>time then return 0 end
 end
 redis.call('GEOADD','geo',lng,lat,id)
 if epoch>0 then
   positions[#positions+1]=key
   positions[#positions+1]=json
   versions[#versions+1]=mark
   versions[#versions+1]=version..':'..sequence..':'..value
   changed[#changed+1]=id
   seenScores[#seenScores+1]=source
   seenScores[#seenScores+1]=id
 else
   redis.call('SET',key,json,'EX',60)
   redis.call('ZADD','seen',received,id)
   redis.call('PUBLISH','tomato:gps',id)
 end
 return 1
end
if #KEYS>0 then
 for k=1,#KEYS,2 do
   local a=(k-1)*3+1
   results[#results+1]=write(KEYS[k],KEYS[k+1],ARGV[a+3],ARGV[a],ARGV[a+1],ARGV[a+2],ARGV[a+4],ARGV[a+5],'0','0')
 end
else
 -- A scoped fleet has one epoch and rate window. All riders are unique.
 local keys,marks={},{}
 local prefix,sequence
 for a=4,#ARGV,6 do
   keys[#keys+1]='gps:'..ARGV[a]
   marks[#marks+1]='version:gps:'..ARGV[a]
 end
 oldPositions=redis.call('MGET',unpack(keys))
 oldVersions=redis.call('MGET',unpack(marks))
 for a=4,#ARGV,6 do
   local id=ARGV[a]
   if sequence~=ARGV[a+5] then
     sequence=ARGV[a+5]
     prefix=ARGV[1]..':'..(tonumber(sequence)-1)..':'
   end
   results[#results+1]=write(keys[#results+1],'riders/:id/location:'..id..ARGV[2],id,ARGV[a+1],ARGV[a+2],ARGV[a+3],ARGV[a+4],nil,ARGV[1],sequence,prefix)
 end
 if #changed>0 then
   storePairs(positions,60)
   storePairs(versions,1200)
   redis.call('ZADD','seen',unpack(seenScores))
   redis.call('PUBLISH','tomato:gps',table.concat(changed,','))
 end
end
return results`;
function writer(redis: (typeof gpsStores)[number]) {
  let loaded: Promise<string> | undefined;
  async function runGps(args: { keys: string[]; arguments: string[] }) {
    // Share script loading across a burst. Retry only a confirmed cache miss.
    for (let i = 0; i < 2; i++) {
      const current = (loaded ??= redis.scriptLoad(gpsScript));
      try {
        return await redis.evalSha(await current, args);
      } catch (e) {
        if (current === loaded) loaded = undefined;
        if (!(e instanceof Error && e.message.startsWith("NOSCRIPT"))) throw e;
      }
    }
    return redis.eval(gpsScript, args);
  }
  type Entry = {
    args: Parameters<typeof runGps>[0];
    resolve: (value: number) => void;
    reject: (error: unknown) => void;
  };
  let queued: Entry[] = [];
  let scheduled = false;
  async function flush() {
    const entries = queued;
    queued = [];
    try {
      const keys: string[] = [],
        values: string[] = [];
      for (const { args } of entries) {
        keys.push(...args.keys);
        values.push(...args.arguments);
      }
      const results = (await boundedRedis(
        runGps({ keys, arguments: values }),
      )) as number[];
      entries.forEach((e, i) => e.resolve(results[i]));
    } catch (error) {
      for (const e of entries) e.reject(error);
    }
  }
  // Coalesce writes within one loop turn. Preserve one Redis result per request.
  function enqueue(args: Entry["args"]) {
    return new Promise<number>((resolve, reject) => {
      queued.push({ args, resolve, reject });
      if (!scheduled) {
        scheduled = true;
        setImmediate(() => {
          scheduled = false;
          if (queued.length) void flush();
        });
      }
      if (queued.length >= 64) void flush();
    });
  }
  return {
    enqueue,
    batch: (args: Entry["args"]) =>
      boundedRedis(runGps(args)) as Promise<number[]>,
  };
}
const writers = new Map(gpsStores.map((store) => [store, writer(store)]));
function fixArgs(
  id: string,
  p: { lng: number; lat: number; timestamp?: string },
) {
  const seen = Date.now(),
    time = p.timestamp ? Date.parse(p.timestamp) : seen;
  const args = {
    keys: [
      "gps:" + id,
      "riders/:id/location:" + id + ":" + Math.floor(seen / 60000),
    ],
    arguments: [
      String(time),
      String(p.lng),
      String(p.lat),
      id,
      JSON.stringify({ ...p, time, seen }),
      String(seen),
    ],
  };
  return args;
}
export type FleetFix = {
  id: string;
  lng: number;
  lat: number;
  timestamp: string;
  sequence: number;
};
function outcome(result: number) {
  switch (result) {
    case 1:
      return "applied";
    case 2:
      return "duplicate";
    case 0:
      return "stale";
    case -2:
      return "conflict";
    case -1:
      return "rate_limited";
    default:
      throw Error("Unexpected GPS result");
  }
}
// One script per participating shard. Keep original indices for mixed rosters.
export async function fleetBatch(fixes: FleetFix[], epoch: number) {
  const groups = new Map<
    typeof redis,
    { keys: string[]; arguments: string[]; indices: number[] }
  >();
  const start = performance.now();
  const receipts = new Array<{
    id: string;
    sequence: number;
    outcome: string;
    updated: boolean;
    redisMs: number;
  }>(fixes.length);
  const seen = Date.now(),
    windowSuffix = ":" + Math.floor(seen / 60000),
    version = String(epoch);
  let suffix = "",
    lastSource = "",
    time = 0;
  for (const [
    index,
    { id, lat, lng, timestamp, sequence },
  ] of fixes.entries()) {
    const store = storeFor(id);
    let group = groups.get(store);
    if (!group) {
      group = {
        keys: [],
        arguments: [
          version,
          windowSuffix,
          bulkStores.has(store) ? "bulk" : "single",
        ],
        indices: [],
      };
      groups.set(store, group);
    }
    if (timestamp !== lastSource) {
      lastSource = timestamp;
      time = Date.parse(timestamp);
      suffix =
        ',"timestamp":' +
        JSON.stringify(timestamp) +
        ',"seen":' +
        Math.min(time, seen) +
        "}";
    }

    // Reuse the canonical number strings in the wire record and the replay fence.
    const x = String(lng),
      y = String(lat);
    group.arguments.push(
      id,
      String(time),
      x,
      y,
      '{"time":' + time + ',"lat":' + y + ',"lng":' + x + suffix,
      String(sequence),
    );
    group.indices.push(index);
  }
  await Promise.all(
    [...groups].map(async ([store, group]) => {
      const results = await writers
        .get(store)!
        .batch(group)
        .catch(() => null);
      const redisMs = performance.now() - start;
      for (const [i, index] of group.indices.entries()) {
        const { id, sequence } = fixes[index];
        const state = results ? outcome(results[i]) : "retryable";
        receipts[index] = {
          id,
          sequence,
          outcome: state,
          updated: state === "applied" || state === "duplicate",
          redisMs,
        };
      }
    }),
  );
  return receipts;
}
export async function ping(
  id: string,
  p: { lng: number; lat: number; timestamp?: string },
) {
  const result = await writers.get(storeFor(id))!.enqueue(fixArgs(id, p));
  if (result === -1)
    throw Object.assign(Error("RATE_LIMIT"), {
      statusCode: 429,
      code: "RATE_LIMIT",
    });
  return result === 1;
}
