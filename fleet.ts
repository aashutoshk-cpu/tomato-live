import { createHash, randomUUID } from "node:crypto";
import { createSigner } from "fast-jwt";
import { setTimeout as sleep } from "node:timers/promises";
import { riderRequest } from "./rider-http.ts";

export function roster(members: { id: string }[]) {
  return createHash("sha256")
    .update(JSON.stringify(members.map((m) => m.id)))
    .digest("hex");
}
// Only the isolated controller issues credentials. Children receive one grant per roster.
export function grant(members: { id: string }[]) {
  if (process.env.ISOLATED_LOAD !== "1")
    throw Error("Requires isolated controller");
  return createSigner({ key: process.env.JWT_SECRET!, expiresIn: "15m" })({
    role: "fleet",
    sub: randomUUID(),
    scope: roster(members),
  });
}
export async function fleetRequest(
  path: "locations" | "enroll" | "revoke",
  token: string,
  payload: object,
  onSocket?: () => void,
  ports = [process.env.PORT, process.env.BACKUP_PORT || process.env.PORT],
) {
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await riderRequest(
        "http://127.0.0.1:" +
          ports[attempt % ports.length] +
          "/api/fleet/" +
          path,
        token,
        payload,
        onSocket,
      );
      // Full replay preserves the signed roster order. Committed fixes are no-ops.
      if (
        attempt === 2 ||
        !result.acks?.some(
          (a: { outcome: string }) => a.outcome === "retryable",
        )
      )
        return { ...result, retries: attempt };
    } catch (error: any) {
      if (attempt === 2 || (error.statusCode && error.statusCode < 500))
        throw error;
    }
    await sleep(50 * 2 ** attempt);
  }
}
