lucide.createIcons();
const $ = (selector) => document.querySelector(selector);
const num = (n) => (n == null ? "—" : n.toLocaleString("en-IN"));
const clock = (ms) =>
  [Math.floor(ms / 60000), Math.floor(ms / 1000) % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
const cells = (values) =>
  Object.entries(values)
    .map(
      ([label, value]) =>
        "<article><span>" +
        label +
        "</span><strong>" +
        num(value) +
        "</strong></article>",
    )
    .join("");
function chart(history) {
  const limit = Math.max(20, Math.ceil((history.at(-1)?.s || 0) / 20) * 20);
  const unit = Math.ceil(
    Math.max(
      4,
      ...history.map((p) => Math.max(p.users, p.waiting, p.assigned)),
    ) / 4,
  );
  const x = (s) => 56 + (520 * s) / limit,
    y = (n) => 175 - (155 * n) / (4 * unit);
  let svg = "";
  for (let i = 0; i <= 4; i++) {
    const h = y(i * unit);
    svg +=
      '<path d="M56 ' +
      h +
      'H576" stroke="#e5e8ef"/><text x="46" y="' +
      (h + 5) +
      '" text-anchor="end">' +
      num(i * unit) +
      '</text><text x="' +
      x((i * limit) / 4) +
      '" y="203" text-anchor="middle">' +
      Math.round((i * limit) / 4) +
      "s</text>";
  }
  for (const [key, color] of [
    ["users", "indigo"],
    ["assigned", "mint"],
    ["waiting", "amber"],
  ]) {
    const points = history.map((p) => x(p.s) + "," + y(p[key])).join(" ");
    svg +=
      '<polyline fill="none" stroke="var(--' +
      color +
      ')" stroke-width="' +
      (key === "users" ? 6 : 3) +
      '" stroke-linejoin="round" points="' +
      points +
      '"/>';
  }
  if (!history.length)
    svg +=
      '<text x="316" y="90" text-anchor="middle">Waiting for first sample</text>';
  $("#chart").innerHTML = svg;
}
let state,
  busy = false;
let presets,
  distributedResults = {},
  fleetResults = {};
const fields = [...document.querySelectorAll(".fields input")];
const buttons = [...document.querySelectorAll("[data-preset]")];
function settings() {
  return {
    ...Object.fromEntries(fields.map((f) => [f.id, f.valueAsNumber])),
    hold: $("#hold").checked,
    ...($("#generator").value && $("#riders").valueAsNumber >= 1000
      ? { generator: $("#generator").value }
      : {}),
  };
}
function fill(c) {
  $("#validation").textContent = "";
  for (const f of fields) f.value = c[f.id];
  $("#generator").value = c.generator || "";
  $("#hold").checked = c.hold;
}
function preview() {
  const c = settings();
  $("#generator").disabled = !(c.riders >= 1000);
  if ($("#generator").disabled) $("#generator").value = "";
  const slots = c.riders * c.capacity;
  const insufficient = slots < c.orders;
  $("#hold").disabled = insufficient;
  if (insufficient) $("#hold").checked = c.hold = false;
  for (const b of buttons)
    b.setAttribute(
      "aria-pressed",
      String(
        Object.keys(presets[b.dataset.preset]).every(
          (k) => c[k] === presets[b.dataset.preset][k],
        ),
      ),
    );
  const bad = fields.find(
    (f) => !Number.isInteger(c[f.id]) || c[f.id] < +f.min || c[f.id] > +f.max,
  );
  const error = bad
    ? "Enter a whole number from 1 to " +
      bad.max +
      " for " +
      bad.parentElement.textContent.trim() +
      "."
    : c.users > c.orders
      ? "Each user needs at least one order to track."
      : c.orders > 150 * c.users
        ? "Allow at most 150 orders per user."
        : "";
  $("#preview").classList.toggle("error", !!error);
  $("#preview").textContent =
    error ||
    num(c.orders) +
      " orders over " +
      clock(c.duration * 1000) +
      " · " +
      num(slots) +
      " rider slots. Deliveries can finish after the order window." +
      (insufficient ? " Peak hold needs one slot per order." : "");
  if (!state?.config) $("#audit").innerHTML = cells(auditValues({}, c));
  const hold = state?.config?.hold ?? c.hold;
  $("#holdStep").hidden = !hold;
  $(".segments").style.gridTemplateColumns = hold
    ? "repeat(5,1fr)"
    : "repeat(4,1fr)";
  if (!$("#settings").disabled) $("#run").disabled = !!error;
}
function auditValues(d, c) {
  return {
    "Reached ready": d.ready ?? 0,
    "Stream errors": d.streamErrors ?? 0,
    "Max rider load": (d.maxLoad || 0) + " / " + (c.capacity || "—"),
    "Tracking updates": d.latency?.tracking?.samples ?? 0,
  };
}
for (const button of buttons)
  button.onclick = () => {
    const preset = presets[button.dataset.preset];
    fill({
      ...preset,
      generator: preset.riders >= 1000 ? $("#generator").value : "",
    });
    preview();
  };
$("#settings").oninput = () => {
  $("#validation").textContent = "";
  preview();
};
// Local 22 Dec 2026 run recorded in REQUIREMENTS_REVIEW.md. Only compare
// the same scenario, and always derive current timings from this run.
const goals = [
  ["gps", "GPS API", 100, 1002],
  ["create", "Create order", 250, 295],
  ["firstOffer", "First offer", 2000, 99],
  ["tracking", "Tracking", 1000, 674],
];
function renderTable(id, profiles, runs, live, rows) {
  const headers = profiles
    .map(
      (p) =>
        '<th scope="col" class="' +
        (p === live ? "sampling" : "") +
        '">' +
        (p.label || num(p.riders)) +
        "</th>",
    )
    .join("");
  $(id).innerHTML =
    '<thead><tr><th scope="col">' +
    (profiles[0].label ? "Metric" : "Riders") +
    "</th>" +
    headers +
    "</tr></thead><tbody>" +
    rows
      .map(([label, read, digits = 0, target]) => {
        const values = runs.map((run) => {
          const value = run ? read(run, run.redisStats) : null;
          if (!Number.isFinite(value)) return "<td>—</td>";
          const style = target ? (value < target ? "good" : "slow") : "";
          return (
            '<td class="' + style + '">' + num(+value.toFixed(digits)) + "</td>"
          );
        });
        return (
          '<tr><th scope="row">' + label + "</th>" + values.join("") + "</tr>"
        );
      })
      .join("") +
    "</tbody>";
}

function drawDistributed(d, profiles) {
  if (d.distributedResults) distributedResults = d.distributedResults;
  const histories = [],
    traces = [];
  let verified = 0,
    sampling = "";
  for (const p of profiles) {
    const prefix = p.riders === 5000 ? "#five" : "#ten";
    const columns = [
      { label: "Burst", mode: "burst" },
      { label: "Pipelined", mode: "pipeline" },
      { label: "Batched", mode: "batch" },
      { label: "Staggered", mode: "spread" },
    ];
    const live =
      d.status === "running" &&
      d.generators &&
      d.redisStats &&
      Object.entries(p).every(([key, value]) => d.config[key] === value) &&
      columns.find((col) => col.mode === d.config.generator);
    if (live) sampling = num(p.riders) + " · " + live.label + " live";
    const runs = columns.map((col) =>
      col === live ? d : distributedResults[col.mode + p.riders],
    );
    for (const i of [1, 2]) {
      const waves = runs[i]?.generators?.waveP95;
      if (waves?.length) {
        histories.push(
          "<h3>" +
            num(p.riders) +
            " riders · " +
            columns[i].label +
            " · ms</h3><ol>" +
            waves
              .map(
                (n, i) =>
                  '<li class="' +
                  (n < 100 ? "under" : "over") +
                  '"><small>' +
                  (i + 1) +
                  "</small> " +
                  num(n) +
                  "</li>",
              )
              .join("") +
            "</ol>",
        );
      }
    }
    // Last complete run before p99 profiling, data/batch-before-p99.json.
    const before = p.riders === 5000 ? [69, 91] : [64, 199];
    const batch = runs[2]?.generators;
    const after = batch?.scheduled;
    $(prefix + "Delta").textContent = !after
      ? "Awaiting batch timings"
      : `Batched · p95 ${before[0]} → ${after.p95} ms · p99 ${before[1]} → ${after.p99} ms · ${columns[2] === live ? "live" : after.p99 < 100 ? "p99 target met" : "p99 target missed"}`;
    const trace = batch?.waveTrace;
    if (trace?.length) {
      const rows = trace
        .map(
          ({ p99, p95, overBudget, retries, tail }, i) =>
            `<tr><th scope="row">${i + 1}</th><td>${p95}</td><td class="${p99 < 100 ? "good" : "slow"}">${p99}</td>${[overBudget, retries, tail.shard, tail.start, tail.socket, tail.queue, tail.query, tail.redis, tail.server].map((v) => "<td>" + num(v) + "</td>").join("")}</tr>`,
        )
        .join("");
      traces.push(`<h3>${num(p.riders)} riders · ${trace.filter((t) => t.p99 < 100).length} of ${trace.length} waves below 100 ms p99</h3>
      <div class="timings"><table><thead><tr>${["Wave", "p95", "p99", "≥100 ms", "Retries", "Shard", "Start lag", "Socket", "DB queue", "DB query", "Redis", "Server"].map((v) => '<th scope="col">' + v + "</th>").join("")}</tr></thead><tbody>${rows}</tbody></table></div>`);
    }
    const met = [];
    for (const [i, col] of columns.entries()) {
      if (!col.mode || col === live || !runs[i]) continue;
      verified++;
      if (runs[i].generators?.scheduled?.p95 < 100) met.push(col.label);
    }
    $(prefix + "Goal").textContent = live
      ? "Provisional"
      : met.length
        ? met.join(" + ") + " p95 under 100 ms"
        : "Goal <100 ms";
    renderTable(prefix + "Gps", columns, runs, live, [
      ["Scheduled p95 · ms", (r) => r.generators?.scheduled?.p95, 0, 100],
      ["Scheduled p99 · ms", (r) => r.generators?.scheduled?.p99, 0, 100],
      ["Request p95 · ms", (r) => r.latency?.gps?.p95, 0, 100],
      ["Request p99 · ms", (r) => r.latency?.gps?.p99],
      ["Socket p95 · ms", (r) => r.generators?.socket?.p95],
      ["Server p95 · ms", (r) => r.profile?.p95.gpsServer, 2],
      ["Validation p95 · ms", (r) => r.generators?.validate?.p95, 2],
      ["Session check p95 · ms", (r) => r.generators?.session?.p95, 2],
      ["Redis wait p95 · ms", (r) => r.profile?.p95.gpsRedis, 2],
      ["Generator setup · ms", (r) => r.generators?.setupMs],
      ["Generator/API pairs", (r) => r.generators?.count],
      ["Redis instances", (r) => r.generators?.stores ?? 1],
      ["Redis CPU avg %", (_, r) => r.avgCpu, 2],
      ["Peak used MiB", (_, r) => r.peakMemory / 1048576, 2],
      ["GPS writes/s", (_, r) => r.avgWrites, 1],
      ["Cycles", (_, r) => r.waves],
      [
        "HTTP posts / cycle",
        (r) => {
          if (r.generators?.posts) return r.generators.posts;
          if (r.config.generator !== "batch") return r.config.riders;
          const n = r.generators.count;
          return Array.from({ length: n }, (_, i) =>
            Math.ceil(
              (Math.floor(((i + 1) * r.config.riders) / n) -
                Math.floor((i * r.config.riders) / n)) /
                100,
            ),
          ).reduce((a, b) => a + b, 0);
        },
      ],
      ["Accepted", (_, r) => r.accepted],
      ["Failed", (_, r) => r.failures],
      [
        "Late cycles",
        (_, r) =>
          r.missedDeadlines ?? (r.maxWaveMs + r.maxLateMs < 5000 ? 0 : null),
      ],
      ["Delivered", (r) => r.delivered],
    ]);
  }
  $("#tailHistory").innerHTML =
    traces.join("") || "<p>Waiting for a profiled batch.</p>";
  $("#waveHistory").innerHTML =
    histories.join("") || "<p>Waiting for the first profiled wave.</p>";
  $("#distributedState").textContent =
    sampling || verified + " of 8 runs verified";
}
function drawFleets(d) {
  if (d.fleetResults) fleetResults = d.fleetResults;
  const profiles = [presets.fleet, presets.fleet5k, presets.fleet10k];
  const live =
    !d.config?.generator &&
    d.status === "running" &&
    d.redisStats &&
    profiles.find((p) =>
      Object.entries(p).every(([key, value]) => d.config[key] === value),
    );
  const runs = profiles.map((p) => (live === p ? d : fleetResults[p.riders]));
  $("#fleetState").textContent = live
    ? num(live.riders) + " riders · live sample"
    : "Verified runs · " + runs.filter(Boolean).length + " of 3";
  function table(id, rows) {
    renderTable(id, profiles, runs, live, rows);
  }
  drawDistributed(d, profiles.slice(1));
  table("#fleetApi", [
    ...goals.map(([key, name, target]) => [
      name + " <small>&lt;" + num(target) + "</small>",
      (d) => d.latency[key]?.p95,
      0,
      target,
    ]),
    ["GPS server", (d) => d.profile?.p95.gpsServer, 2],
    ["GPS API p99", (d) => d.latency.gps?.p99],
    ["Order SQL", (d) => d.profile?.p95.createSql, 2],
    ["GPS Redis wait", (d) => d.profile?.p95.gpsRedis, 2],
    ["Client loop max", (d) => d.clientLoopMaxMs, 1],
  ]);
  table("#fleetRedis", [
    ["GPS writes/s", (_, r) => r.avgWrites, 1],
    ["Commands/s", (_, r) => r.avgOps],
    ["Peak commands/s", (_, r) => r.peakOps],
    ["Mean CPU %", (_, r) => r.avgCpu, 2],
    ["Peak CPU %", (_, r) => r.peakCpu, 2],
    ["Peak used MiB", (_, r) => r.peakMemory / 1048576, 2],
    ["Peak RSS MiB", (_, r) => r.peakRss / 1048576, 2],
    ["PING p95 · ms", (_, r) => r.ping?.p95, 2],
    ["Mean GEOADD · µs", (_, r) => r.geoUs, 2],
  ]);
  table("#fleetChecks", [
    ["Accepted pings", (_, r) => r.accepted],
    ["Failed pings", (_, r) => r.failures],
    ["GPS bursts", (_, r) => r.waves],
    ["Slowest burst · ms", (_, r) => r.maxWaveMs, 1],
    [
      "Late bursts",
      (_, r) =>
        r.missedDeadlines ?? (r.maxWaveMs + r.maxLateMs < 5000 ? 0 : null),
    ],
    ["Evicted keys", (_, r) => r.evictions],
    ["Delivered", (d) => d.delivered],
    ["Stream errors", (d) => d.streamErrors],
    ["Elapsed · sec", (d) => d.elapsed / 1000, 1],
  ]);
}
function comparison(d) {
  const section = $("#comparison");
  section.hidden = !d.latency;
  if (section.hidden) return;
  const same =
    !d.config.generator &&
    Object.entries(presets.fleet).every(
      ([key, value]) => d.config[key] === value,
    );
  const completed = d.status === "passed";
  $("#comparison").classList.toggle("noBaseline", !same);
  let met = 0;
  $("#afterLabel").textContent = completed && same ? "After" : "Current";
  $("#beforeLabel").textContent = same ? "Before" : "";
  $("#benchRows").innerHTML = goals
    .map(([key, name, target, before]) => {
      const actual = d.latency[key]?.p95;
      const ok = actual != null && actual < target;
      if (ok) met++;
      const change =
        same && actual != null
          ? Math.round((actual / before - 1) * 1000) / 10
          : null;
      return (
        "<tr><td>" +
        name +
        "</td><td>&lt;" +
        num(target) +
        "</td><td>" +
        (same ? num(before) : "—") +
        '</td><td class="' +
        (actual == null ? "" : ok ? "good" : "slow") +
        '">' +
        num(actual) +
        "</td><td>" +
        (change == null ? "—" : (change > 0 ? "+" : "") + change + "%") +
        "</td></tr>"
      );
    })
    .join("");
  $("#score").textContent =
    (completed ? "" : "Provisional · ") + met + " / 4 met";
  $("#benchInfo").textContent = same
    ? "Baseline from 22 Dec 2026 · 1,000 riders, 300 orders over 120s. Lower is faster. The new rider client uses separate HTTP pools and includes queue time. A separate full run on 22 Dec with the optimized API and original client measured GPS at 96 ms, creation at 32 ms, first offer at 97 ms and tracking at 53 ms (p95)."
    : "Comparison requires the single-generator 1,000 riders preset. Lower is faster.";
  const profile = d.profile;
  $("#timings").parentElement.hidden = !profile;
  if (profile) {
    const ms = (n) => (n == null ? "—" : num(+n.toFixed(2)) + " ms");
    $("#timings").innerHTML = cells({
      "GPS server p95": ms(profile.p95.gpsServer),
      "GPS Redis wait p95": ms(profile.p95.gpsRedis),
      "Order server p95": ms(profile.p95.createServer),
      "Order SQL p95": ms(profile.p95.createSql),
      "Offers server p95": ms(profile.p95.offersServer),
      "Max DB queue": profile.maxQueue,
      "Max API loop delay": ms(profile.serverLoopMaxMs),
      "Max client loop delay": ms(d.clientLoopMaxMs),
    });
  }
}
function resources(d, running) {
  const r = d.redisStats || {};
  const fmt = (n, suffix = "", digits = 0) =>
    Number.isFinite(n) ? num(+n.toFixed(digits)) + suffix : "—";

  const ms = (n) => fmt(n, " ms", 2);
  $("#sampleState").textContent = running
    ? "Live · isolated Redis"
    : d.redisStats
      ? "Last run · isolated Redis"
      : "Isolated Redis";
  $("#sampleLabel").textContent = running ? "Live" : "Last";
  const rate = (value) => (running ? value : null);
  const gpsLabel = d.config?.generator ? "Scheduled GPS p95" : "GPS API p95";
  const p95 = d.config?.generator
    ? d.generators?.scheduled?.p95
    : d.latency?.gps?.p95;
  $("#gpsStats").innerHTML = cells({
    "Online riders": r.activeRiders,
    "Accepted pings": r.accepted,
    "Failed pings": r.failures,
    [gpsLabel]: ms(p95),
  });

  $("#target").hidden = p95 == null;
  $("#target").classList.toggle("miss", p95 >= 100);
  $("#target").textContent =
    p95 >= 100
      ? gpsLabel + " misses the target of under 100 ms."
      : gpsLabel + " meets the target of under 100 ms.";
  const row = (name, values) =>
    "<tr><td>" +
    name +
    "</td>" +
    values.map((v) => "<td>" + v + "</td>").join("") +
    "</tr>";
  $("#redisTable").innerHTML = [
    row(
      "GPS writes/s",
      [rate(r.writeRate), r.avgWrites, r.peakWrites].map((n) => fmt(n, "", 1)),
    ),
    row(
      "Commands/s",
      [rate(r.ops), r.avgOps, r.peakOps].map((n) => fmt(n)),
    ),
    row(
      "CPU",
      [rate(r.cpu), r.avgCpu, r.peakCpu].map((n) => fmt(n, "%", 2)),
    ),
    row(
      "Used MiB",
      [r.memory / 1048576, null, r.peakMemory / 1048576].map((n) =>
        fmt(n, "", 2),
      ),
    ),
    row(
      "RSS MiB",
      [r.rss / 1048576, null, r.peakRss / 1048576].map((n) => fmt(n, "", 2)),
    ),
  ].join("");
  $("#resourceStats").innerHTML = cells({
    "PING round trip p95": ms(r.ping?.p95),
    "Mean GEOADD": fmt(r.geoUs, " µs", 2),
    "Redis clients": r.clients,
    "Evicted keys": r.evictions,
    "Completed cycles": r.waves,
    "Slowest cycle": ms(r.maxWaveMs),
  });
  $("#burst").textContent = d.redisStats
    ? num(r.writes) +
      " Redis GPS writes. Maximum cycle start delay " +
      ms(r.maxLateMs) +
      ". GPS API latency includes HTTP, authentication and Redis."
    : "Start a test to measure GPS writes and Redis resource use.";
}
function draw(d) {
  if (d.presets) presets = d.presets;
  if (!state || state.id !== d.id) fill(d.config ?? presets.original);
  state = d;
  const running = d.status === "running",
    stopping = d.status === "stopping",
    passed = d.status === "passed";
  drawFleets(d);
  comparison(d);
  resources(d, running);
  const t = d.tracking || {},
    q = d.dispatch || {};
  $("#settings").disabled = running || stopping;
  $("#run").disabled = stopping;
  const c = d.config;
  $("#scenario").hidden = !c;
  if (c)
    $("#scenario").textContent = [
      num(c.users) + " users",
      num(c.orders) + " orders",
      num(c.riders) + " riders",
      "Capacity " + c.capacity,
      clock(c.duration * 1000) + " order window",
      c.generator === "batch"
        ? (c.riders > 5000 ? 6 : 4) + " generators · synchronized batches"
        : c.generator === "pipeline"
          ? (c.riders > 5000 ? 6 : 4) + " generators · synchronized pipeline"
          : c.generator === "spread"
            ? "4 generators · staggered"
            : c.generator === "burst"
              ? "4 generators · synchronized"
              : "Single generator",
      c.hold ? "30s hold" : "No hold",
    ].join(" · ");
  preview();
  $("#run").classList.toggle("stop", running);
  $("#run").textContent = stopping
    ? "Stopping…"
    : running
      ? "Stop test"
      : "Start test";
  $("#phase").textContent = running
    ? d.phase
    : {
        idle: "Ready to run",
        passed: "Correctness checks passed",
        failed: "Test failed",
        stopping: "Stopping test",
        stopped: "Test stopped",
      }[d.status];
  $("#elapsed").textContent = clock(d.elapsed || 0);
  const step = passed
    ? 5
    : d.status === "idle"
      ? -1
      : ({
          "Ramping up": 1,
          "Checking assignments": 1,
          "Holding peak": 2,
          "Completing deliveries": 3,
          Verified: 4,
        }[d.phase] ?? 0);
  document
    .querySelectorAll(".segments span")
    .forEach(
      (el, i) =>
        (el.className = i < step ? "done" : i === step && running ? "now" : ""),
    );
  $("#note").classList.toggle("error", d.status === "failed");
  $("#note").textContent =
    d.status === "failed"
      ? d.error
      : passed
        ? num(d.delivered) +
          " delivered and verified. Last order ready at " +
          clock(d.lastReadyMs) +
          ". No duplicate assignments or capacity violations."
        : stopping
          ? "Closing test connections and removing temporary data."
          : d.status === "stopped"
            ? "Last recorded sample. Test resources have been released."
            : running
              ? "Live samples every second. The test runs even if you leave this page."
              : "Each user tracks their own orders until delivery. You can stop at any time.";
  $("#tiles").innerHTML = cells({
    "Concurrent viewers": t.users ?? 0,
    "Peak users / streams":
      num(d.peakUsers ?? 0) + " / " + num(d.peakStreams ?? 0),
    "Updates / sec": t.eventsPerSecond ?? 0,
    "Orders delivered": d.delivered ?? 0,
  });
  // The dispatch snapshot is cached for two seconds. On completion show
  // sampled peaks instead of stale in-flight counts from the last interval.
  const peak = (key) => num(Math.max(0, ...d.history.map((s) => s[key])));
  $("#queue").innerHTML = passed
    ? cells({
        "Peak waiting": peak("waiting"),
        "Peak offered": peak("pending"),
        "Peak assigned": peak("assigned"),
        Delivered: d.delivered,
      })
    : cells({
        Waiting: q.waiting ?? 0,
        Offered: q.pending ?? 0,
        Assigned: q.assigned ?? 0,
        "Oldest wait": q.waiting ? q.oldest + "s" : "—",
      });
  if (c) $("#audit").innerHTML = cells(auditValues(d, c));
  $("#latency").innerHTML = Object.entries({
    create: "Create order",
    firstOffer: "First offer",
    gps: "GPS API",
    tracking: "Live tracking",
    initialFixAge: "Initial fix age",
  })
    .map(
      ([key, name]) =>
        "<tr><td>" +
        name +
        "</td>" +
        ["p50", "p95", "p99"]
          .map((p) => "<td>" + num(d.latency?.[key]?.[p]) + "</td>")
          .join("") +
        "</tr>",
    )
    .join("");
  $("#peaks").textContent = passed
    ? "Dispatch peaks are sampled. Short spikes may be missed."
    : d.history.length
      ? "Sampled peaks · " +
        peak("waiting") +
        " waiting · " +
        peak("pending") +
        " offered · " +
        peak("assigned") +
        " assigned"
      : "";
  chart(d.history);
}
let revision = 0;
async function sync(action) {
  if (!action && busy) return;
  const v = ++revision;
  if (action) {
    busy = true;
    $("#settings").disabled = true;
    $("#run").disabled = true;
  }
  try {
    const res = await fetch("/demo/load", {
      cache: "no-store",
      signal: AbortSignal.timeout(4500),
      ...(action
        ? {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Tomato-Load": "1",
            },
            body: JSON.stringify({
              action,
              id: state?.id,
              config: action === "start" ? settings() : undefined,
            }),
          }
        : {}),
    });
    const data = await res.json();
    if (res.status === 400 && v === revision) {
      $("#settings").disabled = false;
      $("#run").disabled = false;
      $("#validation").textContent = data.error;
      return;
    }
    if (!res.ok && res.status !== 409) throw Error();
    if (v === revision) draw(data);
  } catch {
    if (v === revision) {
      $("#settings").disabled = true;
      $("#phase").textContent = "Reconnecting…";
      $("#run").disabled = true;
    }
  } finally {
    if (action) busy = false;
  }
}
$("#run").onclick = () => sync(state.status === "running" ? "stop" : "start");
async function monitor() {
  await sync();
  setTimeout(monitor, 1000);
}
monitor();
