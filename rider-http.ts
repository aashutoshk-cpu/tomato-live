import { Agent, request } from "node:http";

// All promises start in the same wave. The caller times socket queueing too.
// Keep polling sockets separate from location writes and long-lived SSE.
const locations = new Agent({
  keepAlive: true,
  maxSockets: 128,
  maxFreeSockets: 128,
  timeout: 15000,
});
const polls = new Agent({
  keepAlive: true,
  maxSockets: 48,
  maxFreeSockets: 48,
  timeout: 15000,
});
export function riderRequest(
  url: string,
  token: string,
  payload?: object,
  onSocket?: () => void,
) {
  const body = payload ? JSON.stringify(payload) : undefined;
  return new Promise<any>((resolve, reject) => {
    const req = request(
      url,
      {
        ...(url.includes("/fleet/")
          ? { signal: AbortSignal.timeout(1200) }
          : {}),
        agent: body ? locations : polls,
        method: body ? "POST" : "GET",
        headers: {
          Authorization: "Bearer " + token,
          ...(body
            ? {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(body),
              }
            : {}),
        },
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (part) => (raw += part));
        res.on("error", reject);
        res.on("end", () => {
          if (res.statusCode !== 200)
            return reject(
              Object.assign(Error("Rider API " + res.statusCode), {
                statusCode: res.statusCode,
              }),
            );
          try {
            resolve(JSON.parse(raw));
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    if (onSocket) req.once("socket", onSocket);
    req.on("error", reject);
    req.on("timeout", () => req.destroy(Error("Rider API timed out")));
    req.end(body);
  });
}
