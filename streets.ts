import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { parseLeg } from "./google.ts";
type Pair = [number, number];
type Point = { lat: number; lng: number };
const ways: [boolean, number[]][] = JSON.parse(
  gunzipSync(
    readFileSync(new URL("./data/blr.json.gz", import.meta.url)),
  ).toString(),
);
const ids = new Map<string, number>(),
  coords: Pair[] = [],
  edges: number[][] = [],
  reverse: number[][] = [];
function node(y: number, x: number) {
  const key = y + ":" + x;
  if (!ids.has(key)) {
    ids.set(key, coords.length);
    coords.push([y / 1e5, x / 1e5]);
    edges.push([]);
    reverse.push([]);
  }
  return ids.get(key)!;
}
for (const [oneWay, path] of ways) {
  let prev = node(path[0], path[1]);
  for (let i = 2; i < path.length; i += 2) {
    const next = node(path[i], path[i + 1]);
    edges[prev].push(next);
    reverse[next].push(prev);
    if (!oneWay) {
      edges[next].push(prev);
      reverse[prev].push(next);
    }
    prev = next;
  }
}
const dist = ([y, x]: Pair, [b, a]: Pair) =>
  Math.hypot(b - y, (a - x) * 0.974) * 111195;
function reachable(start: number, graph: number[][]) {
  const visits = new Set([start]);
  for (const id of visits) for (const n of graph[id]) visits.add(n);
  return visits;
}
// Snap only to roads that can reach the centre and return, avoiding disconnected fragments.
const hub = coords.findIndex(
  (_, i) =>
    edges[i].length >= 3 &&
    reachable(i, edges).size > coords.length / 2 &&
    reachable(i, reverse).size > coords.length / 2,
);
if (hub < 0) throw Error("No central road network");
const back = reachable(hub, reverse);
const network = [...reachable(hub, edges)].filter((id) => back.has(id));
function nearest(p: Point, exclude = -1) {
  const target: Pair = [p.lat, p.lng];
  let best = Infinity,
    index = -1;
  for (const id of network) {
    const d = dist(coords[id], target);
    if (id !== exclude && d < best) {
      best = d;
      index = id;
    }
  }
  return index;
}
export function snap(p: Point) {
  const [lat, lng] = coords[nearest(p)];
  return { lat, lng };
}
function leg(start: number, end: number) {
  // A* over directed road segments with straight-line distance as the lower bound.
  const cost = new Map([[start, 0]]),
    parent = new Map<number, number>(),
    open = new Set([start]);
  const score = new Map([[start, 0]]);
  while (open.size) {
    let curr = -1,
      min = Infinity;
    for (const id of open)
      if (score.get(id)! < min) {
        min = score.get(id)!;
        curr = id;
      }
    if (curr === end) {
      const path: Pair[] = [];
      for (
        let id: number | undefined = end;
        id !== undefined;
        id = parent.get(id)
      )
        path.push(coords[id]);
      return parseLeg({
        duration: Math.max(4, cost.get(end)! / 5.55) + "s",
        polyline: {
          geoJsonLinestring: {
            coordinates: path.reverse().map(([y, x]) => [x, y]),
          },
        },
      });
    }
    open.delete(curr);
    for (const next of edges[curr]) {
      const d = cost.get(curr)! + dist(coords[curr], coords[next]);
      if (d >= (cost.get(next) ?? Infinity)) continue;
      parent.set(next, curr);
      cost.set(next, d);
      score.set(next, d + dist(coords[next], coords[end]));
      open.add(next);
    }
  }
  throw Error("Unreachable road node");
}
export function streets(a: Point, b: Point, c: Point) {
  const from = nearest(a),
    via = nearest(b, from),
    to = nearest(c, via);
  return [leg(from, via), leg(via, to)];
}
