export type Point = { lat: number; lng: number };
type Stop = {
  id: string;
  restaurant_id: string;
  status: string;
  request: { dropoff: Point };
} & Point;
export function distance(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((a.lat - b.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) *
      Math.cos(b.lat * rad) *
      Math.sin(((a.lng - b.lng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(h, 1)));
}

// Rebuild from committed assignments. A pickup already made is never repeated.
export function riderRoute(
  orders: Stop[],
  location: Point | null,
  enabled = true,
) {
  const pickup = (o: Stop) => ({
    kind: "pickup",
    order_ids: [o.id],
    lat: o.lat,
    lng: o.lng,
  });
  const drop = (o: Stop) => ({
    kind: "dropoff",
    order_ids: [o.id],
    ...o.request.dropoff,
  });
  const separate = () => ({
    batched: false,
    stops: orders.flatMap((o) =>
      o.status === "READY" ? [pickup(o), drop(o)] : [drop(o)],
    ),
  });
  if (!enabled || orders.length !== 2 || !location) return separate();
  const [a, b] = orders;
  if (a.restaurant_id !== b.restaurant_id) return separate();
  const ready = orders.filter((o) => o.status === "READY");
  // Only combine a mixed pickup state while the rider is still at the shop.
  if (ready.length === 1 && distance(location, a) > 0.1) return separate();
  const start = ready.length ? a : location;
  const gap = distance(a.request.dropoff, b.request.dropoff);
  const minutes = (km: number) => km * 1.3 * 3;
  const plans = [
    [a, b],
    [b, a],
  ]
    .map(([first, last]) => {
      const leg = distance(start, first.request.dropoff);
      const extra = minutes(
        Math.max(0, leg + gap - distance(start, last.request.dropoff)),
      );
      return { first, last, km: leg + gap, extra };
    })
    .filter((p) => p.extra <= 5)
    .sort((l, r) => l.km - r.km);
  const best = plans[0];
  if (!best) return separate();
  const stops = ready.length
    ? [{ ...pickup(a), order_ids: ready.map((o) => o.id) }]
    : [];
  return {
    batched: true,
    stops: [...stops, drop(best.first), drop(best.last)],
    max_detour_minutes: Math.ceil(best.extra),
  };
}

// Dense queues benefit from searching the full radius immediately. In quiet
// periods short-list nearby riders first. Both paths use the same distance order.
export function dispatchPolicy(waiting: number, free: number, enabled = true) {
  const surge = enabled && waiting >= 3 && waiting > 2 * free;
  return { surge, retryMs: surge ? 300 : 1000 };
}
