// Vercel bundle with an explicit file allowlist.
import { mkdir, copyFile, readFile, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { stripTypeScriptTypes } from "node:module";
const dir = "site";
await mkdir(dir, { recursive: true });
for (const name of ["style.css", "load.css", "soak.js", "soak-metrics.js"])
  await copyFile("web/" + name, dir + "/" + name);
await copyFile(
  "node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
  dir + "/inter.woff2",
);
const api = process.env.PUBLIC_API_ORIGIN || "";
if (api && !/^https:\/\/[a-z0-9.-]+$/i.test(api))
  throw Error("Use an HTTPS origin without credentials or a trailing slash");
const rewrites = api
  ? [
      // An empty wildcard forwards /orders/ and misses Fastify’s exact route.
      "api/orders",
      ...[
        "orders",
        "auth",
        "admin",
        "eval",
        "riders",
        "fleet",
        "payments",
        "support",
      ].map((group) => "api/" + group + "/:path*"),
      "health",
      "docs",
      "docs/:path*",
    ].map((p) => ({
      source: "/" + p,
      destination: api + "/" + p,
    }))
  : [];
await writeFile(
  dir + "/vercel.json",
  JSON.stringify({
    rewrites: [
      ...rewrites,
      { source: "/benchmark", destination: "/benchmark.html" },
    ],
    headers: [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ],
  }),
);
const read = async (name) =>
  JSON.parse(await readFile("data/" + name + ".json", "utf8"));
const report = await read("soak").catch(() => null);
const current =
  report?.status === "completed" ? report : await read("soak-simulators");
await writeFile(dir + "/report.json", JSON.stringify(current));
const sample = await readFile("web/load.html", "utf8");
const logo = sample
  .slice(sample.indexOf('<a class="brand"'), sample.indexOf('<a class="back"'))
  .replace("/#overview", "/");
const repo = "https://github.com/aashutoshk-cpu/tomato-live";
const actions = api
  ? '<a class="primary" href="/docs">Explore API ↗</a><a href="/health">Health check</a>'
  : '<a class="primary" href="' + repo + '#run-locally">Run locally ↗</a>';
const html = `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Tomato Live · Dispatch and tracking</title>
<link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/load.css">
<style>
header{gap:14px}header>a:last-child{font-weight:650}main{max-width:1150px}
.intro{padding:clamp(22px,4vw,48px);background:#182335;color:white;border-radius:18px}
.intro small{color:#ffb6a9;font-weight:700;text-transform:uppercase;letter-spacing:1.5px}
.intro h1{font-size:clamp(30px,5vw,54px);letter-spacing:-.045em;line-height:1.06;max-width:780px;margin:16px 0}
.intro p{max-width:680px;color:#d7e0ee;font-size:16px}
.links{display:flex;gap:12px;flex-wrap:wrap;margin-top:24px}.links a{font-weight:650;padding:12px 15px;border:1px solid #657084;border-radius:10px}
.links .primary{background:#e33929;border-color:#e33929}
.caption{margin:25px 0 4px;font-weight:600}
</style><script type="module" src="/soak.js"></script></head><body>
<header>${logo}<a href="${repo}">GitHub ↗</a></header>
<main><section class="intro"><small>India AI Open · Backend</small>
<h1>Order dispatch and live rider tracking</h1>
<p>Tomato Live matches paid orders to nearby riders, reserves capacity and streams location and ETA updates to customers.</p>
<div class="links">${actions}<a href="${repo}/blob/main/ARCHITECTURE.md">Architecture</a><a href="#soak">Benchmark ↓</a></div></section>
<p class="caption">Recorded local test · ${api ? "Open the API docs above for live requests." : "API hosting pending. This page shows recorded results only."}</p>
<section id="soak" class="box" data-source="/report.json?v=${Date.parse(current.updated)}" aria-labelledby="soakTitle">
<div class="top"><h2 id="soakTitle">30-minute GPS test under CPU contention</h2><small id="soakState"></small></div><div id="soakReport"></div></section>
</main></body></html>`;
await writeFile(
  dir + "/benchmark.html",
  html.replace(
    'class="links">',
    'class="links"><a href="/">← Live dashboard</a>',
  ),
);
await import("./city-routes.mjs");
await writeFile(
  dir + "/streets.json",
  gunzipSync(await readFile("data/blr.json.gz")),
);
for (const name of ["ui.js", "maps.js", "city.js", "public.css"])
  await copyFile("web/" + name, dir + "/" + name);
for (const name of ["leaflet.js", "leaflet.css"])
  await copyFile("node_modules/leaflet/dist/" + name, dir + "/" + name);
await copyFile("node_modules/lucide/dist/umd/lucide.min.js", dir + "/icons.js");
await writeFile(
  dir + "/intent.js",
  stripTypeScriptTypes(await readFile("intent.ts", "utf8")),
);
await mkdir(dir + "/api", { recursive: true });
await copyFile("server/demo-support.mjs", dir + "/api/demo-support.mjs");
const dashboard = (await readFile("web/index.html", "utf8"))
  .replace('<html lang="en">', '<html lang="en" data-fleet>')
  .replace("</head>", '<link rel="stylesheet" href="/public.css"></head>')
  .replace(
    '<div id="route"></div>',
    '<div id="route"></div><a id="google-trip" target="_blank" rel="noopener noreferrer" hidden>Google Maps ↗</a>',
  )
  .replace("Load test</button>", "Benchmarks</button>")
  .replace(
    '<span class="avatar" title="Demo administrator">AD</span>',
    api ? '<a class="docs" href="/docs">API docs ↗</a>' : "",
  )
  .replace(
    "<time></time>",
    '<time></time><label class="pace">Speed <select id="pace" aria-label="Simulation speed"><option value="1">1×</option><option selected value="6">6×</option><option value="15">15×</option></select></label>',
  )
  .replace(
    '<section id="tracking"',
    `<footer class="fleet-foot"><div><strong>Dispatch queue</strong>
<span><b data-stage="ACCEPTED"></b> preparing</span><span><b data-stage="READY"></b> ready</span><span><b data-stage="ASSIGNED"></b> to pickup</span></div>
<div class="about"><a href="https://www.google.com/maps/@?api=1&amp;map_action=map&amp;center=12.9716%2C77.5946&amp;zoom=13" target="_blank" rel="noopener noreferrer">Bengaluru on Google Maps ↗</a> · Simulated fleet · Street routes from <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · No live traffic</div>
<div><a href="${repo}">GitHub ↗</a><a href="${repo}/blob/main/ARCHITECTURE.md">Architecture ↗</a>${api ? '<a href="/docs">API docs ↗</a>' : ""}</div></footer><section id="tracking"`,
  )
  .replace(
    ">Why is it late?</button>",
    ">Why is it late?</button><button>ETA?</button>",
  );
await writeFile(dir + "/index.html", dashboard);
