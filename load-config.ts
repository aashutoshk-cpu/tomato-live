const fleet = {
  users: 300,
  orders: 300,
  riders: 1000,
  capacity: 2,
  duration: 120,
  hold: false,
};
export const presets = {
  original: {
    users: 300,
    orders: 300,
    riders: 100,
    capacity: 2,
    duration: 120,
    hold: false,
  },
  fleet,
  fleet5k: { ...fleet, riders: 5000 },
  fleet10k: { ...fleet, riders: 10000 },
  concurrent: {
    users: 1000,
    orders: 1000,
    riders: 500,
    capacity: 2,
    duration: 10,
    hold: true,
  },
};
export type LoadConfig = typeof presets.original & {
  generator?: "burst" | "spread" | "pipeline" | "batch";
};

export function parseConfig(input: unknown): LoadConfig {
  if (!input || typeof input !== "object")
    throw Error("Invalid test settings.");
  const c = input as LoadConfig;
  for (const field of [
    "users",
    "orders",
    "riders",
    "capacity",
    "duration",
  ] as const) {
    const max =
      field === "riders"
        ? 10000
        : field === "capacity"
          ? 10
          : field === "duration"
            ? 600
            : 1000;
    if (!Number.isInteger(c[field]) || c[field] < 1 || c[field] > max)
      throw Error(`Enter a whole number from 1 to ${max} for ${field}.`);
  }
  const { users, orders, riders, capacity, duration, hold = false } = c;
  if (users > orders)
    throw Error("Each user needs at least one order to track.");
  if (orders > 150 * users)
    throw Error(
      "Allow at most 150 orders per user to stay within the order rate limit.",
    );
  if (typeof hold !== "boolean" || (hold && riders * capacity < orders))
    throw Error(
      "Holding all orders requires enough rider slots for every order.",
    );
  if (
    c.generator !== undefined &&
    (riders < 1000 ||
      (c.generator !== "burst" &&
        c.generator !== "spread" &&
        c.generator !== "pipeline" &&
        c.generator !== "batch"))
  )
    throw Error(
      "Distributed GPS needs at least 1,000 riders and a valid schedule.",
    );
  return {
    users,
    orders,
    riders,
    capacity,
    duration,
    hold,
    ...(c.generator ? { generator: c.generator } : {}),
  };
}

export function timeoutMs(c: LoadConfig) {
  // Allow queued orders to cycle through pickup and delivery in waves.
  return (
    (c.duration + 120 + 15 * Math.ceil(c.orders / (c.riders * c.capacity))) *
    1000
  );
}

export function isFleet(c: LoadConfig) {
  return [fleet, presets.fleet5k, presets.fleet10k].some((p) =>
    Object.entries(p).every(([k, v]) => c[k as keyof LoadConfig] === v),
  );
}

// Only the dedicated CLI can request the contention fixture. The normal
// dashboard form retains its original duration and resource limits.
export function soakConfig(mode: string): LoadConfig {
  if (mode !== "full" && mode !== "smoke") throw Error("Invalid soak mode");
  return {
    ...presets.fleet10k,
    generator: "batch",
    duration: mode === "full" ? 1800 : 20,
    ...(mode === "smoke" ? { users: 10, orders: 10 } : {}),
  };
}
