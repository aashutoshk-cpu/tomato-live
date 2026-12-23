import { createConnection, type Socket } from "node:net";
import { once } from "node:events";
import { near } from "./client.ts";

const now = () => performance.timeOrigin + performance.now();
type Rider = { id: string; token: string };

// This loopback client speaks only the fixed-length JSON responses returned by
// the local location endpoint. HTTP/1.1 orders replies within each socket.
export function parseFrame(input: string) {
  const split = input.indexOf("\r\n\r\n");
  if (split < 0) return;
  const headers = input.slice(0, split);
  const size = /\r\ncontent-length: (\d+)\r?$/im.exec(headers);
  if (!headers.startsWith("HTTP/1.1 200 ") || !size)
    throw Error("GPS HTTP response failed: " + headers.split("\r\n")[0]);
  const end = split + 4 + Number(size[1]);
  if (input.length < end) return;
  const reply = JSON.parse(input.slice(split + 4, end));
  if (
    reply.updated !== true ||
    !Number.isFinite(reply.serverMs) ||
    !Number.isFinite(reply.redisMs)
  )
    throw Error("GPS write was not acknowledged");
  return { reply, end };
}
export async function pipeline(port: number, riders: Rider[], offset: number) {
  const host = "127.0.0.1";
  const headers = riders.map(
    ({ id, token }) =>
      "POST /api/riders/" +
      id +
      "/location HTTP/1.1\r\nHost: " +
      host +
      ":" +
      port +
      "\r\nAuthorization: Bearer " +
      token +
      "\r\nContent-Type: application/json\r\nContent-Length: ",
  );
  const sockets: Socket[] = await Promise.all(
    Array.from({ length: 12 }, async () => {
      const socket = createConnection({ host, port }).setNoDelay();
      await once(socket, "connect");
      socket.on("timeout", () => socket.destroy());
      socket.on("error", () => socket.destroy());
      return socket;
    }),
  );
  return async (due: number, step: number) => {
    const gps: number[] = [],
      scheduled: number[] = [],
      server: number[] = [],
      redis: number[] = [],
      socket: number[] = [];
    const start = now();
    await Promise.all(
      sockets.map(
        (s, k) =>
          new Promise<void>((resolve, reject) => {
            if (s.destroyed) return reject(Error("Closed GPS connection"));
            let pending = 0,
              input = "",
              i = k;
            function flush() {
              let batch = "";
              for (; i < headers.length && pending < 16; i += sockets.length) {
                const angle = offset + i + step;
                const body = JSON.stringify({
                  lat: near.lat + 0.006 * Math.sin(angle),
                  lng: near.lng + 0.006 * Math.cos(angle),
                });
                batch += headers[i] + body.length + "\r\n\r\n" + body;
                pending++;
              }
              s.write(batch);
            }
            function closed() {
              reject(Error("Interrupted GPS pipeline"));
            }
            function read(chunk: Buffer) {
              input += chunk.toString("latin1");
              try {
                while (pending) {
                  const frame = parseFrame(input);
                  if (!frame) {
                    if(pending<=8 && i<headers.length)flush();
                    return;
                  }
                  input = input.slice(frame.end);
                  const end = now();
                  gps.push(end - start);
                  scheduled.push(end - due);
                  server.push(frame.reply.serverMs);
                  redis.push(frame.reply.redisMs);
                  pending--;
                }
                if (input) throw Error("Unexpected GPS response");
                if (i < headers.length) return flush();
                s.off("data", read);
                s.off("close", closed);
                s.setTimeout(0);
                resolve();
              } catch (e) {
                reject(e);
              }
            }
            s.once("close", closed);
            s.setTimeout(15000);
            s.on("data", read);
            flush();
          }),
      ),
    );
    return { gps, scheduled, server, redis, socket, failures: 0 };
  };
}
