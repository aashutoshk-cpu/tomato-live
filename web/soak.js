import { pressureBuckets, summarize, underLimit } from "./soak-metrics.js";

const panel = document.querySelector("#soak");
const fmt = (n) => n.toLocaleString("en-US");
const ms = (n) => n.toFixed(2) + " ms";
const cpu = (n) => (n == null ? "—" : n.toFixed(1) + "%");
function chart(rows) {
  if (!rows.length) return "<p>Collecting the first 12 waves…</p>";
  const max = Math.max(
    125,
    Math.ceil(Math.max(...rows.map((r) => r.p99)) / 25) * 25,
  );
  return `<div class="soakPlot" role="img" aria-label="Minute p95 and p99 latency with a dashed 100 millisecond target. Exact values in the table below.">
    <span style="top:0">${max} ms</span>
    <div class="soakGoal" style="bottom:${10000 / max}%"><span>100 ms</span></div>
    ${rows.map((r, i) => `<div title="Minute ${i + 1} · p95 ${ms(r.p95)} · p99 ${ms(r.p99)}"><b style="height:${(100 * r.p95) / max}%"></b><b style="height:${(100 * r.p99) / max}%"></b>${i === 0 || (i + 1) % 5 === 0 ? `<span>${i + 1}</span>` : ""}</div>`).join("")}
    </div>`;
}
function comparison(d, current) {
  const b = d.baseline;
  if (!b?.generators?.scheduled) return "";
  const before = summarize(b);
  const finished = d.status === "completed";
  const closed = d.simulators === "closed";
  const names = closed
    ? ["Simulators running", "Simulators closed"]
    : ["Before", "After"];
  const rates = (s, total) =>
    total ? ((100 * s) / total).toFixed(1) + "%" : "—";
  const columns = [b, d];
  const worst = d.generators.waveTrace[current.metrics[1].wave - 1].tail;
  const saturated = d.cpuSamples.slice(-60).filter((c) => c.host >= 99).length;
  const late = d.generators.waveTrace
    .slice(-60)
    .filter((w) => !underLimit(d.config.riders, w.overBudget, 99)).length;
  const pressure = columns.map(pressureBuckets);
  function row(title, values) {
    return `<tr><th scope="row">${title}</th>${values.map((v) => `<td>${typeof v === "number" ? ms(v) : v}</td>`).join("")}</tr>`;
  }
  const delta = (a, z) => {
    const n = z - a;
    return (n > 0 ? "+" : "") + ms(n);
  };
  return `<div class="soakCompare"><h3>${closed ? "Simulator comparison" : "Before and after"} · ${finished ? "30 minutes per run" : "partial rerun"}</h3>
  <p>Overall p95 changed by ${delta(b.generators.scheduled.p95, d.generators.scheduled.p95)} and p99 by ${delta(b.generators.scheduled.p99, d.generators.scheduled.p99)}. Both runs share the host with five CPU workers. Background load varies.</p>
  <div class="soakScroll"><table aria-label="GPS contention comparison"><thead><tr><th>Run</th><th>GPS p95</th><th>GPS p99</th><th>Waves missing p95</th><th>Waves missing p99</th><th>CPU</th></tr></thead><tbody>
  ${[before, current]
    .map((s, i) => {
      const w = columns[i].generators.waveTrace.length;
      return `<tr><th scope="row">${names[i]}</th>${s.metrics.map((m) => `<td class="${m.ok ? "met" : "miss"}">${ms(m.value)}</td>`).join("")}${s.metrics.map((m) => `<td>${w - m.waves}/${w}</td>`).join("")}<td>${cpu(s.host)}</td></tr>`;
    })
    .join("")}</tbody></table></div>
  <p>In wave ${current.metrics[1].wave}, the p99 batch took ${ms(worst.socket)} to reach a socket after the generator started. The API measured ${ms(worst.server)} of server work, including ${ms(worst.redis)} waiting on Redis.</p>
  ${finished ? `<p>In the final five minutes, ${saturated}/60 CPU readings reached 99% or higher and ${late}/60 waves missed p99.</p>` : ""}
  <details id="soakProfile"><summary>Latency profile and CPU breakdown</summary>
  <div class="soakScroll"><table aria-label="Latency stages"><thead><tr><th>Metric</th><th>Before</th><th>After</th></tr></thead><tbody>
  ${[95, 99]
    .map((p, i) =>
      row(
        `Minutes missing p${p}`,
        [before, current].map(
          (s) => `${s.rows.length - s.metrics[i].minutes}/${s.rows.length}`,
        ),
      ),
    )
    .join("")}
  ${[95, 99]
    .map((p, i) =>
      row(
        `Worst wave p${p}`,
        [before, current].map((s) => s.metrics[i].worst + " ms"),
      ),
    )
    .join("")}
  ${row(
    "Fixes ≥100 ms",
    [before, current].map((s) => fmt(s.overBudget)),
  )}
  ${row(
    "Stress process · average cores",
    [before, current].map((s) => s.cores?.toFixed(2) ?? "—"),
  )}
  ${row(
    "Concurrent batch limit per generator",
    columns.map((c) => String(c.generators.maxBatchRequests)),
  )}
  ${row(
    "HTTP batches per wave",
    columns.map((c) => String(c.generators.posts)),
  )}
  ${[
    ["socket", "Wave start to socket"],
    ["session", "Session lookup"],
    ["redis", "Redis wait"],
    ["server", "API processing"],
  ]
    .map(([k, name]) =>
      row(
        name + " p99",
        columns.map((c) => c.generators[k].p99),
      ),
    )
    .join("")}
  </tbody></table></div>
  <p>Socket timing includes preparing batches and waiting for earlier requests. API time includes session and Redis waits. Each stage has its own percentile and the values cannot be added.</p>
  <div class="soakScroll"><table aria-label="Wave p99 misses by host CPU"><thead><tr><th>Host CPU</th><th>Before · p99 misses</th><th>After · p99 misses</th></tr></thead><tbody>
  ${pressure[0]
    .map((bucket, i) =>
      row(
        bucket.label,
        pressure.map((col) => {
          const a = col[i];
          return a.count
            ? `${a.slow99}/${a.count} · ${rates(a.slow99, a.count)}`
            : "—";
        }),
      ),
    )
    .join("")}
  </tbody></table></div><p>CPU readings span the interval ending at each wave report. The load generators, six API replicas and six Redis shards ran locally.</p></details></div>`;
}

function render(d) {
  const g = d.generators;
  const stale =
    d.status === "running" && Date.now() - Date.parse(d.updated) > 25000;
  const status = stale
    ? "Updates paused"
    : {
        running: "Running",
        completed: "Completed",
        failed: "Failed",
        stopped: "Stopped",
      }[d.status] || "Unavailable";
  panel.hidden = false;
  const label = document.querySelector("#soakState");
  label.textContent = status + " · " + new Date(d.updated).toLocaleString();
  if (!g?.scheduled) {
    document.querySelector("#soakReport").textContent =
      "No recorded waves yet.";
    return;
  }
  const summary = summarize(d);
  const { rows, metrics, host, cores, overBudget, retries } = summary;
  const w = g.waveTrace.length;
  const stats = d.redisStats;
  const continuous = metrics.every((m) => m.waves === w);
  const open = panel.querySelector("#soakMinutes")?.open;
  const profileOpen = panel.querySelector("#soakProfile")?.open;
  document.querySelector("#soakReport").innerHTML = `
    <p>10,000 moving riders · ${g.posts} synchronized batches every 5 seconds · ${w} of 360 waves · Google Maps disabled</p>
    <div class="soakCards">
      ${metrics
        .map(
          (
            m,
          ) => `<div>Overall ${m.key}<strong class="${m.ok ? "met" : "miss"}">${ms(m.value)}</strong>
      ${m.minutes}/${rows.length} minutes and ${m.waves}/${w} waves under 100 ms
      <p>Worst ${m.key} · ${m.worst} ms in wave ${m.wave} · ${cpu(d.cpuSamples.find((s) => s.wave === m.wave)?.host)} host CPU</p></div>`,
        )
        .join("")}
      <div>Average host CPU<strong>${cpu(host)}</strong>${d.threads} stress workers on ${d.cores} logical cores<p>Stress process · ${cores?.toFixed(2) ?? "—"} cores on average</p></div>
      <div>GPS fixes accepted<strong>${fmt(stats.accepted)}</strong>${fmt(overBudget)} took at least 100 ms<p>${fmt(stats.failures)} failures · ${fmt(retries)} batch retries</p></div>
    </div>
    <h3 class="${continuous ? "met" : "miss"}">${continuous ? "Both targets held in every recorded wave" : "The 100 ms target was missed in at least one wave"}</h3>
    ${comparison(d, summary)}
    <p>GPS latency by minute &nbsp; <span class="key95">● p95</span> &nbsp; <span class="key99">● p99</span></p>
    ${chart(rows)}
    <p>${fmt(stats.writes)} Redis writes · ${stats.missedDeadlines} missed 5-second deadlines · ${d.delivered}/${d.config.orders} orders delivered · ${g.rotations} grant renewals</p>
    <details id="soakMinutes" ${open ? "open" : ""}><summary>Minute breakdown and measurement method</summary>
    <p>Each minute covers 12 waves and 120,000 fixes. Latency runs from scheduled send to acknowledgment, including queueing and retries. Percentiles use individual fixes. Pass counts use unrounded times. Wave values round up to whole milliseconds. CPU averages use elapsed time between wave reports, including initial setup.</p>
    <div class="soakScroll"><table><thead><tr><th>Minute</th><th>Host CPU</th><th>p95</th><th>p99</th><th>Fixes ≥100 ms</th><th>Waves with p99 ≥100 ms</th></tr></thead>
    <tbody>${rows.map((r, i) => `<tr><th scope="row">${i + 1}</th><td>${cpu(r.host)}</td>${[95, 99].map((p) => `<td class="${underLimit(r.samples, r.overBudget, p) ? "met" : "miss"}">${ms(r["p" + p])}</td>`).join("")}<td>${fmt(r.overBudget)}</td><td>${r.slowWaves}/12</td></tr>`).join("")}</tbody></table></div></details>`;
  if (profileOpen && panel.querySelector("#soakProfile"))
    panel.querySelector("#soakProfile").open = true;
}
let previous;
async function refresh() {
  let delay = 5000;
  try {
    const response = await fetch(panel.dataset.source || "/demo/soak", {
      cache: "no-store",
    });
    if (!response.ok) throw Error();
    const d = await response.json();
    if (d.status !== "running") delay = 30000;
    if (d.status === "idle") return;
    if (previous !== d.updated) {
      render(d);
      if (!previous && location.hash === "#soak") panel.scrollIntoView();
      previous = d.updated;
    } else if (
      d.status === "running" &&
      Date.now() - Date.parse(d.updated) > 25000
    )
      render(d);
  } catch {
    panel.hidden = false;
    document.querySelector("#soakState").textContent =
      "Unable to refresh · Retrying";
    previous = null;
  } finally {
    if (!panel.dataset.source) setTimeout(refresh, delay);
  }
}
refresh();
