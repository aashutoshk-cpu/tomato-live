// Build once, never request routing on page loads. All coordinates are synthetic.
import { snap, streets } from "../streets.ts";
import { writeFile } from "node:fs/promises";
let seed = 8245;
const random = () =>
  (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32;
const shops = Array.from({ length: 20 }, (_, i) =>
  snap({
    lat: 12.9716 + (Math.floor(i / 5) - 1.5) * 0.015 + (random() - 0.5) * 0.005,
    lng: 77.5946 + ((i % 5) - 2) * 0.019 + (random() - 0.5) * 0.007,
  }),
);
const point = () =>
  snap({ lat: 12.942 + random() * 0.059, lng: 77.548 + random() * 0.093 });
const distance = (a, b) => Math.hypot(a.lat - b.lat, a.lng - b.lng);
const fleet = Array.from({ length: 100 }, (_, i) => {
  const stops = [0, 1, 2].map((k) => {
    const shop = (i + 7 * k) % 20;
    let drop;
    do drop = point();
    while (
      distance(drop, shops[shop]) < 0.014 ||
      distance(drop, shops[shop]) > 0.046
    );
    return { shop, drop };
  });
  return stops.map(({ shop, drop }, j) => {
    const from = stops[(j + 2) % 3].drop;
    if (distance(from, shops[shop]) === 0) throw Error("Empty pickup");
    const [pickup, delivery] = streets(from, shops[shop], drop);
    const path = pickup.path.concat(delivery.path.slice(1));
    return [
      shop,
      pickup.path.length - 1,
      path.flatMap(([y, x]) => [
        Math.round(y * 1e5) - 1297000,
        Math.round(x * 1e5) - 7759000,
      ]),
    ];
  });
});
await writeFile("site/city.json", JSON.stringify(fleet));
