import { provider } from "./maps.js";
const hosted = document.documentElement.hasAttribute("data-fleet");
if (hosted && location.hash === "#soak") location.replace("/benchmark#soak");
const demo = hosted ? await import("./city.js") : null;
let fleet;
const googleMaps = hosted
  ? null
  : await provider().catch(() => {
      document.querySelector("#live").textContent =
        "Google Maps failed to load";
      throw Error("Check the Google Maps browser key and restrictions");
    });
const L = googleMaps || window.L;
const $ = (s) => document.querySelector(s),
  $$ = (s) => [...document.querySelectorAll(s)];
const icons = new Map();
const icon = (name) => {
  if (icons.has(name)) return icons.get(name);
  const svg = lucide.createElement(lucide.icons[name]);
  svg.classList.add("lucide");
  icons.set(name, svg.outerHTML);
  return icons.get(name);
};
lucide.createIcons();
const shops = [
  "Meghana Foods",
  "Truffles",
  "Empire Restaurant",
  "A2B",
  "The Pizza Bakery",
  "MTR",
  "Nagarjuna",
  "Social",
  "Third Wave Coffee",
  "Udupi Palace",
  "Dindigul Thalappakatti",
  "Chai Point",
  "Leon’s Burgers",
  "Koshy’s",
  "Corner House",
  "Biryani Zone",
  "Rameshwaram Cafe",
  "Burger Craft",
  "Chutney Chang",
  "FreshMenu",
];
const meals = [
  "CookingPot",
  "Hamburger",
  "Utensils",
  "Soup",
  "Pizza",
  "Sandwich",
  "Beef",
  "Salad",
  "Coffee",
  "Soup",
  "CookingPot",
  "CupSoda",
  "Hamburger",
  "Utensils",
  "IceCreamCone",
  "CookingPot",
  "Coffee",
  "Sandwich",
  "Salad",
  "Soup",
];
const colors = ["red", "amber", "purple", "green", "blue"];
const stages = {
  ACCEPTED: ["Preparing", "amber"],
  READY: ["Ready", "purple"],
  PICKED_UP: ["On the way", "blue"],
  DELIVERED: ["Delivered", "green"],
  ASSIGNED: ["To pickup", "red"],
  AVAILABLE: ["Available", "green"],
};
const state = (o) =>
  o.status === "READY" && o.state === "assigned" ? "ASSIGNED" : o.status;
const badge = (i) =>
  '<span class="badge ' + colors[i % 5] + '">' + icon(meals[i]) + "</span>";
const statusTag = (k) =>
  '<span class="status ' + stages[k][1] + '">' + stages[k][0] + "</span>";
const center = [12.9716, 77.5946],
  bounds = [
    [12.939, 77.544],
    [13.004, 77.645],
  ];
function makeMap(id) {
  if (googleMaps) return new L.Surface(id);
  const m = L.map(id, {
    zoomControl: false,
    zoomSnap: 0.1,
    minZoom: 10,
    maxZoom: 18,
  }).setView(center, 13);
  const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution:
      '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    subdomains: "abcd",
    maxZoom: 19,
  }).addTo(m);
  if (hosted)
    tiles.once("tileerror", () => demo.drawFallback(m, L).catch(() => {}));
  m.attributionControl.setPrefix(false);
  new ResizeObserver(() => m.invalidateSize()).observe($("#" + id));
  return m;
}
const map = makeMap("map"),
  route = makeMap("route");
function recenter() {
  map.invalidateSize().fitBounds(bounds, { padding: [15, 15], animate: false });
}
$("#center").onclick = recenter;
$("#plus").onclick = () => map.zoomIn();
$("#minus").onclick = () => map.zoomOut();
const groups = [
    "On the way",
    "To pickup",
    "Available",
    "Restaurants",
    "Drop-offs",
  ],
  palette = ["#286ae4", "#ec493a", "#0caa7e", "#232935", "#8c58e4"],
  visible = [true, true, true, true, false];
function showLayers() {
  $("#legend").innerHTML = groups
    .map((g, i) =>
      visible[i]
        ? "<span>" +
          (i < 3
            ? scooter(palette[i])
            : i === 3
              ? landmark()
              : '<i style="background:' + palette[i] + '"></i>') +
          g +
          "</span>"
        : "",
    )
    .join("");
  $("#legend").hidden = !visible.some(Boolean);
}
showLayers();
$("#options").innerHTML = groups
  .map(
    (g, i) =>
      '<label><input type="checkbox" ' +
      (visible[i] ? "checked" : "") +
      ">" +
      (i < 3 ? scooter(palette[i]) : i === 3 ? landmark() : landmark(true)) +
      g +
      "</label>",
  )
  .join("");
function menu(open) {
  $("#options").hidden = !open;
  $("#layers").setAttribute("aria-expanded", String(open));
}
$("#layers").onclick = () => menu($("#options").hidden);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    menu(false);
    $("#filters").hidden = true;
  }
});

$$("#options input").forEach(
  (e, i) =>
    (e.onchange = () => {
      visible[i] = e.checked;
      showLayers();
      paint();
    }),
);
const markerIcon = (html, size) =>
  L.divIcon({ className: "", html, iconSize: [size, size] });
function scooter(color, angle = 0) {
  return `<svg class="scooter" viewBox="0 0 36 36" style="color:${color};transform:rotate(${angle}deg)" aria-hidden="true">
 <path d="M14 6Q18 1 22 6L23 9L29 10L28 15L26 18V32H10V18L8 15L7 10L13 9Z" fill="white" stroke="white" stroke-width="4" stroke-linejoin="round"/>
 <rect x="13" y="4" width="10" height="26" rx="5" fill="#182034"/>
 <path d="M9 11H27M11 12L13 19H23L25 12" fill="none" stroke="#222c40" stroke-width="4.2" stroke-linecap="round"/>
 <path fill="currentColor" d="M11 10Q18 0 25 10L22 15H14Z"/>
 <path d="M15 8Q18 5 21 8" fill="none" stroke="#fff" stroke-width="2"/>
 <rect x="9" y="20" rx="3" width="18" height="12" fill="currentColor" stroke="#172c48" stroke-width="1.4"/>
 <rect x="11" y="26" width="14" height="2.2" fill="#fff" rx="1"/>
 <circle cx="18" cy="16" r="6.5" fill="#142338"/>
 <circle cx="18" cy="17" r="5.3" fill="currentColor"/>
 <path d="M14 15Q18 12 22 15" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round"/>
 </svg>`;
}
const courier = `<svg class="courier" viewBox="0 0 72 64" aria-hidden="true">
<ellipse cx="36" cy="56" rx="29" ry="3" fill="#0f2142" opacity=".22"/>
<g stroke-linejoin="round" stroke-linecap="round">
<path d="M8 45V22H23Q17 7 32 5Q44 6 44 18L40 26L51 30L56 23L62 30L58 36Q74 49 60 56H13Q2 54 8 45" fill="white" stroke="white" stroke-width="6"/>
<g fill="#142338" stroke="#192739" stroke-width="2"><circle cx="18" cy="48" r="9"/><circle cx="55" cy="48" r="9"/></g>
<g fill="#d1dceb" stroke="#586579" stroke-width="3"><circle cx="18" cy="48" r="5"/><circle cx="55" cy="48" r="5"/></g>
<path d="M42 43L49 29L56 48" fill="none" stroke="#27324a" stroke-width="4"/>
<path d="M25 32L40 35L38 44H44" stroke="#142238" stroke-width="7" fill="none"/>
<path d="M7 45Q9 33 26 36L34 44H44L49 29H55L49 48H30L25 45Z" fill="#f74229" stroke="#a9221c" stroke-width="1.8"/>
<path d="M46 43Q52 33 63 41" fill="none" stroke="#ff5935" stroke-width="4"/>
<rect x="6" y="20" width="18" height="17" rx="3" fill="#ec3727" stroke="#a9221c" stroke-width="1.5"/>
<path stroke="white" stroke-width="3" d="M10 29H20"/>
<path d="M31 22L27 33" stroke="#e53625" stroke-width="12"/>
<path d="M33 24L41 31L49 30" fill="none" stroke="#ff714b" stroke-width="5"/>
<path d="M47 29L55 27" stroke="#1b283c" stroke-width="3"/>
<circle cx="55" cy="28" r="4" fill="#ffe089" stroke="#da4927" stroke-width="2"/>
<circle cx="33" cy="16" r="10" fill="#182639"/>
<path d="M22 16Q23 4 34 5Q42 6 44 14H32L30 21H23Z" fill="#fa4029"/>
<path d="M27 11L32 9" stroke="white" stroke-width="2.5"/>
<path d="M34 16H43L40 20H33Z" fill="#bbebfa"/>
</g></svg>`;
function landmark(home = false) {
  return `<svg class="landmark" viewBox="0 0 40 44" aria-hidden="true">
 <path d="M6 4H34Q38 4 38 9V31Q38 35 33 35H25L20 41L15 35H7Q2 35 2 30V9Q2 4 6 4" fill="${home ? "#148762" : "#222c40"}" stroke="white" stroke-width="2.5"/>
 ${home ? '<path fill="white" d="M7 20L20 9L33 20H30V30H23V22H17V30H10V20Z"/>' : '<path fill="#fff" d="M10 11H30L33 18V20Q30 24 27 20Q23 24 20 20Q16 24 13 20Q10 24 7 20V18Z"/><path fill="#ffc574" d="M14 11H18L17 19H12ZM22 11H26L28 19H23Z"/><path fill="white" d="M10 23H13V27H22V23H26V30H10ZM28 23H30V30H28Z"/>'}
 </svg>`;
}
const pin = (i, angle) =>
  markerIcon(scooter(palette[i], angle), hosted ? 24 : 30);
const shopIcon = markerIcon(landmark(), 28);
const xy = (p) => [p.lat, p.lng];
const marks = new Map();
function slide(m, p) {
  if (m.seen === p.seen) return;
  const previous = m.seen;
  m.seen = p.seen;
  cancelAnimationFrame(m.frame);
  const a = m.getLatLng(),
    start = performance.now();
  // Keep unfinished turns when the next GPS fix arrives early.
  const duration = hosted
    ? 2020
    : p.customer
      ? Math.min(5000, Math.max(1000, (p.seen - previous || 4000) + 250))
      : 3800;
  const nodes = [
    [a.lat, a.lng],
    ...(m.pending || []),
    ...(p.trail || []),
    [p.lat, p.lng],
  ];
  const reduced = matchMedia("(prefers-reduced-motion:reduce)").matches;
  if (
    !previous ||
    reduced ||
    (hosted && p.seen - previous > 5000) ||
    (p.customer && p.seen - previous > 9000)
  ) {
    m.pending = [];
    m.setLatLng([p.lat, p.lng]);
    return;
  }
  const distances = [0];
  for (let i = 1; i < nodes.length; i++)
    distances.push(
      distances[i - 1] +
        Math.hypot(
          nodes[i][0] - nodes[i - 1][0],
          nodes[i][1] - nodes[i - 1][1],
        ),
    );
  function step(t) {
    const f = Math.max(0, Math.min(1, (t - start) / duration));
    const d = distances.at(-1) * f;
    let i = 1;
    while (i < nodes.length - 1 && distances[i] < d) i++;
    const ratio =
      (d - distances[i - 1]) / (distances[i] - distances[i - 1] || 1);
    m.setLatLng(
      nodes[i].map((v, j) => nodes[i - 1][j] + (v - nodes[i - 1][j]) * ratio),
    );
    if (p.customer || hosted) m.pending = f < 1 ? nodes.slice(i) : [];
    if (f < 1) m.frame = requestAnimationFrame(step);
  }
  m.frame = requestAnimationFrame(step);
}
let city = { orders: [], riders: [] },
  page = "",
  filter = "",
  selected = null,
  loaded = false;
const ridersById = new Map(),
  assigned = new Map();
const rname = (r) => "Rider " + String(r.index + 1).padStart(3, "0");
function paint() {
  const keep = new Set();
  function put(key, p, i, title, action) {
    if (!visible[i] || !Number.isFinite(p.lat)) return;
    keep.add(key);
    let m = marks.get(key);
    if (!m) {
      m =
        i === 4
          ? L.circleMarker(xy(p), {
              radius: 4,
              color: "white",
              weight: 1,
              fillColor: palette[i],
              fillOpacity: 0.9,
            })
          : L.marker(xy(p), {
              icon: i === 3 ? shopIcon : pin(i, p.heading),
              zIndexOffset: i === 3 ? 400 : 0,
            });
      m.addTo(map)
        .bindTooltip(title)
        .on("click", () => m.action());
      marks.set(key, m);
    }
    m.action = action;
    m.getElement?.()?.setAttribute("aria-label", title);
    if (i < 3) {
      const style = i + "-" + p.heading;
      if (style !== m.style) {
        m.setIcon(pin(i, p.heading));
        m.style = style;
      }
      slide(m, p);
    }
  }
  for (const r of city.riders) {
    const o = assigned.get(r.id);
    put(r.id, r, !o ? 2 : o.status === "PICKED_UP" ? 0 : 1, rname(r), () =>
      o ? track(o) : focusRider(r),
    );
  }
  for (const o of city.orders) {
    put("s" + o.shop, o, 3, shops[o.shop], () => showOrders(shops[o.shop]));
    put(o.id, o.dropoff, 4, "#" + o.no, () => track(o));
  }
  for (const [key, m] of marks)
    if (!keep.has(key)) {
      m.remove();
      marks.delete(key);
    }
}
function focusRider(r) {
  location.hash = "overview";
  setTimeout(() => {
    map.setView(xy(r), 15);
    marks.get(r.id)?.openTooltip();
  }, 120);
}
function showOrders(term) {
  location.hash = "orders";
  setTimeout(() => {
    $("#search").value = term;
    list();
  }, 100);
}
function track(o) {
  if (o) location.hash = "track/" + o.id;
}
function preferred() {
  return (
    city.orders.find(
      (o) =>
        o.status === "PICKED_UP" &&
        ridersById.get(o.rider_id)?.lat &&
        map.distance(xy(ridersById.get(o.rider_id)), xy(o.dropoff)) > 1800,
    ) ||
    city.orders.find((o) => o.status === "PICKED_UP") ||
    city.orders.find((o) => o.rider_id) ||
    city.orders[0]
  );
}
$("#customer").onclick = () =>
  page === "track" ? (location.hash = "overview") : track(preferred());
$("#all").onclick = () => (location.hash = "orders");
$$("nav button[data-page]").forEach(
  (b) => (b.onclick = () => (location.hash = b.dataset.page)),
);
$("#load-mode").onclick = () =>
  location.assign(hosted ? "/benchmark" : "/load-test");
const stats = [
  ["Package", "Total orders", "red"],
  ["Bike", "Riders online", "green"],
  ["Navigation", "On the way", "blue"],
  ["CircleCheckBig", "Delivered", "purple"],
];
$("#stats").innerHTML = stats
  .map(
    ([k, n, c]) =>
      '<article><div class="symbol ' +
      c +
      '">' +
      icon(k) +
      "</div><div><span>" +
      n +
      "</span><strong>—</strong></div></article>",
  )
  .join("");
function showUsage(usage, google, fallback, pending) {
  $("#usage").hidden = page !== "overview" || !usage;
  if ($("#usage").hidden) return;
  const { limit, used, remaining, refreshUsed, refreshLimit, enabled } = usage;
  $("#used").textContent = used + " / " + limit;
  $("#remaining").textContent = remaining;
  $("#google-count").textContent = google;
  $("#local-count").textContent = fallback;
  const bar = $("#quota-bar");
  bar.max = limit || 1;
  bar.value = used;
  bar.dataset.level = !remaining
    ? "full"
    : remaining <= limit * 0.2
      ? "low"
      : "normal";
  const dispatched = used - refreshUsed;
  const dispatchLimit = limit - refreshLimit;
  $("#balance-label").textContent =
    remaining && dispatched >= dispatchLimit ? "left for traffic" : "left";
  $("#dispatch-budget").textContent =
    dispatched + " / " + dispatchLimit + " used";
  $("#traffic-budget").textContent =
    refreshUsed + " / " + refreshLimit + " used";
  const state = !enabled
    ? "Google routing is off. "
    : !remaining
      ? "Daily limit reached. "
      : dispatched >= dispatchLimit
        ? "Remaining requests are reserved for traffic refreshes. "
        : "";
  $("#usage-note").textContent =
    state +
    "Local Routes API limit · Resets at 5:30 am IST (00:00 UTC). Includes retries, excludes map loads. Fallback uses OpenStreetMap." +
    (pending ? " Awaiting route data for " + pending + "." : "");
}
function showOps(data) {
  const panel = $("#ops");
  panel.hidden = page !== "overview" || !data;
  if (panel.hidden) return;
  const { tracking: t, dispatch: q } = data;
  $("#gateway-state").textContent = t.connected ? "Connected" : "Reconnecting";
  $("#gateway-state").classList.toggle("offline", !t.connected);
  $("#viewers").textContent = t.users.toLocaleString();
  $("#streams").textContent = t.streams.toLocaleString();
  $("#peak").textContent = t.peak.toLocaleString();
  $("#rate").textContent = t.eventsPerSecond.toFixed(1);
  $("#waiting").textContent = q.waiting;
  $("#offered").textContent = q.pending;
  $("#assigned").textContent = q.assigned;
  $("#oldest").textContent = !q.waiting
    ? "—"
    : q.oldest < 60
      ? q.oldest + "s"
      : q.oldest < 3600
        ? Math.floor(q.oldest / 60) + "m " + (q.oldest % 60) + "s"
        : Math.floor(q.oldest / 3600) +
          "h " +
          Math.floor((q.oldest % 3600) / 60) +
          "m";
}
function update() {
  const { orders, riders } = city;
  const g = riders.filter((r) => r.source === "google").length,
    local = riders.filter((r) => r.source === "osm").length;
  showOps(city.metrics);
  showUsage(city.usage, g, local, riders.length - g - local);
  $("#coverage").textContent = g + local + " / " + riders.length + " on roads";
  $("#coverage").title =
    g + " Google routes · " + local + " local street routes";
  $("#street-credit").hidden = hosted || !local;
  if (hosted) {
    const counts = {};
    for (const o of orders) counts[state(o)] = (counts[state(o)] || 0) + 1;
    for (const el of $$("[data-stage]"))
      el.textContent = counts[el.dataset.stage] || 0;
  }
  assigned.clear();
  ridersById.clear();
  riders.forEach((r, i) => {
    r.index = i;
    ridersById.set(r.id, r);
  });
  for (const o of orders)
    if (o.state === "assigned") assigned.set(o.rider_id, o);
  const values = [
    orders.length,
    riders.filter((r) => r.seen).length,
    orders.filter((o) => o.status === "PICKED_UP").length,
    orders.filter((o) => o.status === "DELIVERED").length,
  ];
  $$("#stats strong").forEach((e, i) => (e.textContent = values[i]));
  if (page === "overview") paint();
  if (page !== "track") list();
}
let lastList = "";
function list() {
  const riders = page === "riders",
    q = $("#search").value.toLowerCase().trim();
  const arr = riders ? city.riders : city.orders;
  const content =
    arr
      .map((x, i) => {
        const o = riders ? assigned.get(x.id) : x;
        const k = o ? state(o) : "AVAILABLE";
        const title = riders ? rname(x) : "#TL-" + o.no,
          sub = riders
            ? o
              ? "Order #TL-" + o.no
              : "No active order"
            : shops[o.shop];
        if (
          (filter && k !== filter) ||
          !(title + " " + sub + " " + x.id).toLowerCase().includes(q)
        )
          return "";
        return (
          '<button class="item" data-index="' +
          i +
          '">' +
          (riders
            ? '<span class="badge blue">' + icon("Bike") + "</span>"
            : badge(x.shop)) +
          "<div><strong>" +
          title +
          "</strong><small>" +
          sub +
          "</small></div>" +
          statusTag(k) +
          "</button>"
        );
      })
      .join("") || '<p class="empty">No matches found</p>';
  if (content !== lastList) {
    $("#list").innerHTML = content;
    lastList = content;
  }
}
$("#list").onclick = (e) => {
  const b = e.target.closest(".item");
  if (!b) return;
  const i = b.dataset.index;
  if (page === "riders") {
    const r = city.riders[i],
      o = assigned.get(r.id);
    o ? track(o) : focusRider(r);
  } else track(city.orders[i]);
};
$("#search").oninput = list;
$("#filter").onclick = () => ($("#filters").hidden = !$("#filters").hidden);
document.addEventListener("click", (e) => {
  if (!e.target.closest(".maptools")) menu(false);
  if (!e.target.closest("#filter")) $("#filters").hidden = true;
});
function resetFilter() {
  const keys =
    page === "riders"
      ? ["AVAILABLE", "ASSIGNED", "PICKED_UP"]
      : ["ACCEPTED", "READY", "ASSIGNED", "PICKED_UP", "DELIVERED"];
  $("#filters").innerHTML = ["", ...keys]
    .map(
      (k) =>
        '<button data-key="' +
        k +
        '">' +
        (k ? stages[k][0] : "All statuses") +
        "</button>",
    )
    .join("");
  $("#filters").onclick = (e) => {
    if (e.target.tagName === "BUTTON") {
      filter = e.target.dataset.key;
      $("#filter").classList.toggle("red", !!filter);
      list();
    }
  };
}
let stream,
  vehicle,
  path,
  points = [],
  latest,
  version = 0;
function live(text) {
  $("#live").textContent = hosted && text === "Live" ? "Live demo" : text;
  $("#live").classList.toggle("on", text === "Live");
}
async function navigate() {
  const v = ++version;
  stream?.abort();
  const [name, id] = location.hash.slice(1).split("/");
  if (hosted && fleet && page === "track") city = fleet.snapshot();
  page = ["orders", "riders", "track"].includes(name) ? name : "overview";
  if (name === "customer" && preferred()) {
    location.replace("#track/" + preferred().id);
    return;
  }
  const tracking = page === "track";
  document.body.classList.toggle("customer-page", tracking);
  cancelAnimationFrame(vehicle?.frame);
  latest = null;
  points = [];
  $("#customer").innerHTML = tracking
    ? icon("ArrowLeft") + "Dashboard"
    : icon("Smartphone") + "Customer view";
  $("h1").textContent = {
    overview: "Dispatch overview",
    orders: "Orders",
    riders: "Riders",
    track: "Track your order",
  }[page];
  $("#tracking").hidden = !tracking;
  $("#ops").hidden = page !== "overview" || !city.metrics;
  $("#usage").hidden = page !== "overview" || !city.usage;
  $("#stats").hidden = $("#workspace").hidden = tracking;
  document.body.classList.toggle(
    "full",
    page === "orders" || page === "riders",
  );
  $$("nav button[data-page]").forEach((b) =>
    b.classList.toggle("selected", page === b.dataset.page),
  );
  window.scrollTo(0, 0);
  if (tracking) {
    $("#restaurant").textContent = "Tomato Live";
    $("#phase").textContent = "Finding your order…";
    $("#summary").textContent =
      $("#arrival-time").textContent =
      $("#estimate").textContent =
        "";
    $("#route-credit").hidden = true;
    $("#detail").scrollTop = 0;
    $("#mode").textContent = hosted ? "On-device AI · Demo" : "Order support";
    $("form input").value = "";
    live("Connecting");
    $("#messages").replaceChildren();
    selected = null;
    route.eachLayer((l) => {
      if (!l.baseRoad && !(l instanceof L.TileLayer)) route.removeLayer(l);
    });
    vehicle = path = null;
    try {
      const data = hosted
        ? city
        : await fetch("/demo/city?track=" + encodeURIComponent(id)).then((r) =>
            r.json(),
          );
      if (v !== version) return;
      selected = data.orders.find((o) => o.id === id);
      if (!selected) throw Error();
      route.invalidateSize();
      L.marker(xy(selected), { icon: markerIcon(landmark(), 42) })
        .addTo(route)
        .bindTooltip(shops[selected.shop]);
      L.marker(xy(selected.dropoff), {
        icon: markerIcon(landmark(true), 46),
      })
        .addTo(route)
        .bindTooltip("Your destination");
      stream = new AbortController();
      if (!document.hidden) listen(selected, stream.signal);
    } catch {
      if (v !== version) return;
      $("#phase").textContent = "Order unavailable";
      $("#summary").textContent =
        "This order has left the demo. Choose another order in Overview.";
    }
    return;
  }
  $("#panelHead h2").textContent =
    page === "riders"
      ? "Fleet directory"
      : page === "orders"
        ? "All orders"
        : "Live orders";
  $("#search").value = "";
  $("#search").placeholder =
    page === "riders" ? "Search riders" : "Search orders or restaurants";
  filter = "";
  $("#filter").classList.remove("red");
  resetFilter();
  if (page === "overview") {
    recenter();
    live("Live");
  }
  update();
}
document.addEventListener("visibilitychange", () => {
  if (
    page !== "track" ||
    !selected ||
    ["DELIVERED", "CANCELLED"].includes(latest?.status)
  )
    return;
  stream?.abort();
  if (!document.hidden) {
    stream = new AbortController();
    listen(selected, stream.signal);
  }
});
async function listen(o, signal) {
  if (hosted) {
    const tick = () => {
      if (signal.aborted) return;
      city = fleet.snapshot();
      update();
      latest = city.orders.find((x) => x.id === o.id);
      live("Live");
      renderOrder(o, latest);
      if (latest.status !== "DELIVERED") setTimeout(tick, 2000);
    };
    tick();
    return;
  }
  try {
    const res = await fetch("/api/orders/" + o.id + "/track", {
      headers: { Authorization: "Bearer " + o.token },
      signal,
    });
    if (!res.ok) throw Error();
    let buf = "";
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      buf += chunk;
      const frames = buf.split("\n\n");
      buf = frames.pop();
      for (const f of frames)
        if (f.includes("data: ")) {
          if (signal.aborted) return;
          latest = JSON.parse(f.split("data: ")[1]);
          live("Live");
          renderOrder(o, latest);
          if (["DELIVERED", "CANCELLED"].includes(latest.status)) return;
        }
    }
  } catch {}
  if (!signal.aborted) {
    live("Reconnecting");
    setTimeout(() => {
      if (!signal.aborted) listen(o, signal);
    }, 2500);
  }
}
function fit() {
  if (points.length)
    route.fitBounds(points, { padding: [65, 65], maxZoom: 16 });
}
$("#fit").onclick = fit;
$("#help").onclick = () => {
  $("#support").focus({ preventScroll: true });
  $("#support").scrollIntoView({ block: "center" });
};
new ResizeObserver(() => {
  if (page === "track" && $("#route").clientWidth) fit();
}).observe($("#route"));

function freshness() {
  const label = $("#freshness");
  if (!label || !latest?.location) return;
  const age = Math.max(
    0,
    Math.floor((Date.now() - latest.location.seen) / 1000),
  );
  const delayed = age > 15 || !$("#live").classList.contains("on");
  label.classList.toggle("delayed", delayed);
  label.textContent = delayed
    ? "Last fix " + age + "s ago"
    : "Live · " + age + "s ago";
  if (delayed) $("#estimate").textContent = "Waiting for a fresh GPS update";
}
setInterval(freshness, 1000);
function renderOrder(o, d) {
  const r = ridersById.get(d.rider_id);
  const stage = {
    PLACED: 0,
    ACCEPTED: 0,
    READY: 1,
    PICKED_UP: 2,
    DELIVERED: 3,
    CANCELLED: -1,
  }[d.status];
  const finished = stage === 3 || stage === -1;
  if (hosted) {
    const link = $("#google-trip");
    const pos = d.location || o.dropoff;
    link.hidden = !pos;
    if (pos) {
      link.href =
        "https://www.google.com/maps/search/?api=1&query=" +
        encodeURIComponent(xy(pos).join(","));
      link.textContent =
        (d.location ? "Rider" : "Drop-off") + " on Google Maps ↗";
    }
  }
  const eta = d.eta_minutes;
  const line =
    !finished && (googleMaps || d.routeSource === "osm") && d.road
      ? d.road
      : [];
  const metres = line.reduce(
    (total, pt, i) => total + (i ? route.distance(line[i - 1], pt) : 0),
    0,
  );
  const distance =
    metres > 999
      ? (metres / 1000).toFixed(1) + " km"
      : Math.ceil(metres / 10) * 10 + " m";
  $("#route-credit").hidden = hosted || d.routeSource !== "osm" || finished;
  $("#restaurant").textContent = shops[o.shop];
  const phase =
    stage < 0
      ? "Order cancelled"
      : [
          d.status === "PLACED" ? "Order placed" : "Preparing your food",
          r ? "Your rider is heading to pickup" : "Finding a delivery partner",
          "Your order is on the way",
          "Your order has arrived",
        ][stage];
  if ($("#phase").textContent !== phase) $("#phase").textContent = phase;
  $("#arrival-time").innerHTML = finished
    ? icon("Package") + "Order #TL-" + o.no
    : eta == null
      ? "Waiting for GPS"
      : icon("Clock") + "Arriving in <b>" + eta + " min</b>";
  $("#estimate").textContent = finished
    ? ""
    : [
        metres ? distance + " left" : "",
        d.traffic
          ? d.trafficUpdatedAt
            ? "Traffic updated " +
              new Date(d.trafficUpdatedAt).toLocaleTimeString("en-IN", {
                timeZone: "Asia/Kolkata",
                hour: "numeric",
                minute: "2-digit",
              }) +
              " IST"
            : "Traffic at dispatch"
          : d.routeSource === "osm"
            ? hosted
              ? "Simulated ETA"
              : "Road estimate"
            : "",
      ]
        .filter(Boolean)
        .join(" · ");
  $("#summary").innerHTML =
    (stage < 0
      ? ""
      : '<div class="steps">' +
        ["Preparing", "Ready", "Picked up", "Delivered"]
          .map(
            (s, i) =>
              '<span class="' +
              (i <= stage ? "done" : "") +
              '"' +
              (i === stage ? ' aria-current="step"' : "") +
              "><i>" +
              icon(
                i < stage
                  ? "Check"
                  : ["CookingPot", "ShoppingBag", "Bike", "House"][i],
              ) +
              "</i>" +
              s +
              "</span>",
          )
          .join("") +
        "</div>") +
    (r && !finished
      ? '<div class="rider"><span class="badge courier-avatar">' +
        courier +
        "</span><div><strong>" +
        rname(r) +
        "</strong><small>Delivery partner</small></div>" +
        '<span id="freshness">' +
        (d.stale ? "GPS unavailable" : "Connecting") +
        "</span></div>"
      : "") +
    '<div class="rider">' +
    badge(o.shop) +
    "<div><strong>" +
    shops[o.shop] +
    "</strong><small>#TL-" +
    o.no +
    " · 1 meal</small></div><div class=price><strong>₹" +
    o.total / 100 +
    "</strong><small>Paid</small></div></div>";
  freshness();
  const first =
    !path ||
    (!vehicle && d.location) ||
    path.stage !== stage ||
    path.trafficUpdatedAt !== d.trafficUpdatedAt ||
    (!path.routed && d.road);
  points = [xy(o), xy(o.dropoff)];
  if (!finished && d.location) {
    if (stage === 2) points = [xy(o.dropoff)];
    points.push(xy(d.location));
    if (!vehicle)
      vehicle = L.marker(xy(d.location), {
        icon: markerIcon(courier, 57),
        zIndexOffset: 500,
      }).addTo(route);
    const west = d.location.heading > 180;
    if (vehicle.west !== west) {
      vehicle.west = west;
      vehicle.setIcon(
        markerIcon(
          '<div class="driver" style="transform:scaleX(' +
            (west ? -1 : 1) +
            ')">' +
            courier +
            "</div>",
          57,
        ),
      );
    }
    slide(vehicle, { ...d.location, trail: d.trail, customer: true });
  } else if (vehicle) {
    vehicle.remove();
    vehicle = null;
  }

  if (!path)
    path = L.polyline(line, {
      color: "#265fe2",
      weight: hosted ? 5 : 4,
      dashArray: hosted ? null : "7 9",
    }).addTo(route);
  else path.setLatLngs(line);
  path.stage = stage;
  path.trafficUpdatedAt = d.trafficUpdatedAt;
  path.routed = !!d.road;
  if (line.length) points = [...points, ...line];
  if (first) fit();
}
async function ask(question) {
  const o = selected;
  if (!o || !question.trim()) return;
  const box = $("#messages");
  const msg = (text, c = "") => {
    const p = document.createElement("p");
    p.className = c;
    p.textContent = text;
    box.append(p);
    box.scrollTop = box.scrollHeight;
    return p;
  };
  msg(question, "mine");
  if (hosted) {
    const d = latest || o;
    const local = demo.support(
      question,
      d,
      d.location ? rname(d.location) : "Your rider",
    );
    const reply = msg(local);
    $("#mode").textContent = "On-device AI · Demo";
    if (question === "ETA?" || local.startsWith("I can help")) return;
    const stageOf = (order) =>
      order.status === "READY" && order.location ? "PICKUP" : order.status;
    const stage = stageOf(d);
    const params = new URLSearchParams({
      stage,
      topic: demo.predict(question),
    });
    try {
      const res = await fetch("/api/demo-support?" + params, {
        signal: AbortSignal.timeout(7000),
      });
      if (!res.ok) return;
      const { answer } = await res.json();
      const now = latest || o;
      if (
        !answer ||
        !reply.isConnected ||
        selected?.id !== o.id ||
        stageOf(now) !== stage ||
        box.lastElementChild !== reply
      )
        return;
      reply.textContent =
        answer +
        (now.eta_minutes
          ? " About " +
            now.eta_minutes +
            " min remaining at the simulated pace."
          : "");
      $("#mode").textContent = "Claude · Demo";
      box.scrollTop = box.scrollHeight;
    } catch {
      // Keep the instant local answer if offline or over budget.
    }
    return;
  }
  const response = msg("Checking your order…");
  try {
    const res = await fetch("/api/support/ask", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + o.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ order_id: o.id, question }),
    });
    const d = await res.json();
    if (!res.ok) throw Error();
    response.textContent = d.answer
      .replaceAll("_", " ")
      .replace(
        /Order status is ([A-Z ]+)\./,
        (_, v) => "Your order is " + v.toLowerCase() + ".",
      );
    $("#mode").textContent =
      d.source === "model" ? "AI connected" : "Local AI · Live data";
  } catch {
    response.textContent = "Support is unavailable. Please try again shortly.";
  }
  box.scrollTop = box.scrollHeight;
}
$("form").onsubmit = (e) => {
  e.preventDefault();
  ask($("form input").value);
  $("form input").value = "";
};
$$("#questions button").forEach((b) => (b.onclick = () => ask(b.textContent)));
function clock() {
  $("time").textContent =
    new Date().toLocaleTimeString("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }) + " IST";
}
clock();
setInterval(clock, 1000);
window.onhashchange = navigate;
async function refresh() {
  if (hosted && loaded && document.hidden) {
    setTimeout(refresh, 1000);
    return;
  }
  if (loaded && page === "track") {
    setTimeout(refresh, hosted ? 1000 : 2500);
    return;
  }
  try {
    if (hosted) {
      if (!fleet) {
        const res = await fetch("/city.json");
        if (!res.ok) throw Error("Could not load streets");
        fleet = demo.simulation(await res.json());
        const speed = $("#pace");
        fleet.setSpeed(Number(speed.value));
        speed.onchange = () => fleet.setSpeed(Number(speed.value));
      }
      city = fleet.snapshot();
    } else {
      const res = await fetch("/demo/city");
      if (!res.ok) throw Error();
      city = await res.json();
    }
    if (!loaded) {
      loaded = true;
      navigate();
    }
    update();
    if (page !== "track") live("Live");
  } catch (e) {
    console.error(e);
    $("#gateway-state").textContent = "Stale";
    $("#gateway-state").classList.add("offline");
    live("Reconnecting");
  }
  setTimeout(refresh, hosted ? 2000 : 2500);
}
refresh();
