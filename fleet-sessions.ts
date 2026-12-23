import { pool } from "./db.ts";
type Check = {
  session: string;
  service: string;
  scope: string;
  queued: number;
  resolve: (
    value:
      | { epoch: number; queueMs: number; queryMs: number; size: number }
      | undefined,
  ) => void;
  reject: (error: unknown) => void;
};
let pending: Check[] = [];
let active = false;

// Detach before the query so new requests cannot join an older snapshot.
export function sessionEpoch(session: string, service: string, scope: string) {
  return new Promise<Parameters<Check["resolve"]>[0]>((resolve, reject) => {
    // One in-flight lookup per replica. Let new arrivals collect while
    // PostgreSQL is busy, without sharing an earlier authorization result.
    if (!active) {
      active = true;
      setImmediate(flush);
    }
    pending.push({
      queued: performance.now(),
      session: session.toLowerCase(),
      service,
      scope,
      resolve,
      reject,
    });
  });
}
async function flush() {
  const batch = pending.splice(0, 128);
  const start = performance.now();
  try {
    const { rows } = await pool.query<{
      session: string;
      service: string;
      scope: string;
      epoch: string;
    }>({
      name: "active-fleet-sessions",
      text: `SELECT session,service,scope,epoch FROM fleet_sessions
        WHERE session=ANY($1::uuid[]) AND NOT revoked AND expires>clock_timestamp()`,
      values: [batch.map((item) => item.session)],
    });
    const queryMs = performance.now() - start;
    const grants = new Map(rows.map((row) => [row.session, row]));
    for (const item of batch) {
      const grant = grants.get(item.session);
      item.resolve(
        grant && grant.service === item.service && grant.scope === item.scope
          ? {
              epoch: Number(grant.epoch),
              queueMs: start - item.queued,
              queryMs,
              size: batch.length,
            }
          : undefined,
      );
    }
  } catch (error) {
    for (const item of batch) item.reject(error);
  } finally {
    if (pending.length) setImmediate(flush);
    else active = false;
  }
}
