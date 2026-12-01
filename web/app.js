"use strict";
/* HACCP Cold Chain dashboard. Polls the API (through nginx at /api) every 5 seconds.
   Pure helpers live in lib.js (window.HL) and are unit-tested in web/tests. */

const { esc, fmtT, limits, inRange, agoText, daysText, gaugeScale, fraction, sparkPath, routeProgress, overallStatus } = window.HL;

const API = "/api";
const REFRESH_MS = 5000;
// Same route as simulators/truck.py: Khenchela warehouse to the Batna shop
const ROUTE = [[35.4358, 7.1433], [35.46, 6.93], [35.49, 6.65], [35.52, 6.40], [35.5559, 6.1741]];
const KIND_LABELS = { temperature: "Temperature", transit_breach: "Transit breach", sensor_silent: "Silent sensor", expiry: "Expiry" };
const STATUS = { ok: ["ok", "In range"], alert: ["bad", "Out of range"], offline: ["off", "Silent"], unknown: ["off", "Waiting"] };
const C = { ok: "#43dc9c", warn: "#f6bd4f", bad: "#ff6b6b", off: "#8495a5", glacier: "#6fd3ea", frost: "#93b4c4", grid: "rgba(200,235,255,.07)" };

const state = {
  source: "fridge-1", hours: 1, sources: [], readings: {}, charts: {}, map: null, truck: null,
  seenAlerts: null, delivery: null, equipment: [], busy: false,
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const tag = (status) => { const [cls, txt] = STATUS[status] || STATUS.unknown; return `<span class="tag ${cls}">${txt}</span>`; };
const clock = (iso, sec = true) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false, ...(sec ? { second: "2-digit" } : {}) }) : "–");
const iso = (d) => d.toISOString().slice(0, 10);

async function api(path, options = {}) {
  const r = await fetch(API + path, { cache: "no-store", headers: { "Content-Type": "application/json" }, ...options });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const detail = Array.isArray(body.detail) ? body.detail.map((d) => d.msg).join("; ") : body.detail;
    throw new Error(detail || `HTTP ${r.status}`);
  }
  return body;
}

function toast(title, text = "", level = "ok") {
  const el = document.createElement("div");
  el.className = `toast ${level}`;
  el.innerHTML = `<strong>${esc(title)}</strong>${esc(text)}`;
  $("#toasts").append(el);
  setTimeout(() => { el.classList.add("leave"); setTimeout(() => el.remove(), 320); }, level === "bad" ? 7000 : 4200);
}

// ------------------------------------------------------------------ verdict, facts, thermometers
function renderVerdict(kpis, alerts) {
  const critical = alerts.find((a) => a.severity === "critical");
  const v = overallStatus(kpis, state.sources, critical ? critical.message : "");
  const box = $("#verdict");
  box.dataset.level = v.level;
  $("#verdict-label").textContent = { ok: "All clear", warn: "To check", bad: "Action needed" }[v.level];
  $("#verdict-title").textContent = v.title;
  $("#verdict-detail").textContent = v.detail;
  const facts = [
    ["Zones in range", `${kpis.zones_ok} of ${kpis.zones_total}`, kpis.zones_ok < kpis.zones_total ? "bad" : ""],
    ["Open alerts", kpis.open_alerts, kpis.critical_alerts ? "bad" : kpis.open_alerts ? "warn" : ""],
    ["Trucks on route", kpis.trucks_on_route, ""],
    ["Expiring in 3 days", kpis.batches_expiring_soon, kpis.batches_expiring_soon ? "warn" : ""],
    ["Expired batches", kpis.batches_expired, kpis.batches_expired ? "bad" : ""],
    ["Cold-chain breaches", kpis.batches_breach, kpis.batches_breach ? "bad" : ""],
  ];
  $("#facts").innerHTML = facts.map(([l, v2, cls]) => `<div class="${cls}"><dt>${esc(l)}</dt><dd>${esc(v2)}</dd></div>`).join("");
}

/** Create the element of a sensor once, then only update it: keeps focus and transitions. */
function keyed(container, code, make) {
  let el = container.querySelector(`[data-code="${CSS.escape(code)}"]`);
  if (!el) { el = make(); el.dataset.code = code; container.append(el); }
  return el;
}

function renderThermos() {
  const box = $("#thermos");
  for (const s of state.sources) {
    const el = keyed(box, s.code, () => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "thermo"; b.setAttribute("role", "listitem");
      b.innerHTML = '<div class="tube"><div class="band"></div><div class="liquid"></div></div><span class="t"></span><span class="n"></span>';
      b.addEventListener("click", () => { selectSource(s.code); $("#delivery").scrollIntoView(); });
      return b;
    });
    const { min, max } = gaugeScale(s.lo, s.hi);
    const top = 1 - fraction(s.hi, min, max);
    const bottom = s.lo === null || s.lo === undefined ? 0 : fraction(s.lo, min, max);
    el.dataset.status = s.status;
    $(".band", el).style.cssText = `top:${(top * 100).toFixed(1)}%;bottom:${(bottom * 100).toFixed(1)}%`;
    $(".liquid", el).style.height = `calc(${(fraction(s.temp, min, max) * 100).toFixed(1)}% - 10px)`;
    $(".t", el).textContent = fmtT(s.temp);
    $(".n", el).textContent = s.short;
    el.setAttribute("aria-label", `${s.name}: ${fmtT(s.temp)}, limits ${limits(s.lo, s.hi)}, ${STATUS[s.status]?.[1] || "waiting"}`);
  }
}

// ------------------------------------------------------------------ zone tiles
function renderZones() {
  const box = $("#zones");
  for (const s of state.sources) {
    const el = keyed(box, s.code, () => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "zone glass";
      b.innerHTML = `<div class="zone-top"><div><div class="zone-name"></div><div class="zone-sub"></div></div><span class="st"></span></div>
        <div class="zone-temp"></div><svg class="spark" viewBox="0 0 200 40" preserveAspectRatio="none" aria-hidden="true"><path/></svg>
        <div class="zone-foot"><span class="lim"></span><span class="seen"></span></div>`;
      b.addEventListener("click", () => selectSource(s.code));
      return b;
    });
    el.dataset.status = s.status;
    el.setAttribute("aria-pressed", String(s.code === state.source));
    $(".zone-name", el).textContent = s.name;
    $(".zone-sub", el).textContent = s.sub;
    $(".st", el).innerHTML = tag(s.status);
    const t = s.temp === null || s.temp === undefined ? "–" : s.temp.toFixed(1);
    $(".zone-temp", el).innerHTML = `${esc(t)}<small>°C</small>`;
    $(".spark path", el).setAttribute("d", sparkPath((state.readings[s.code] || []).map((p) => p.temperature), 200, 40, 3));
    $(".lim", el).textContent = `Limits ${limits(s.lo, s.hi)}`;
    $(".seen", el).textContent = agoText(s.seen);
  }
}

function selectSource(code) {
  state.source = code;
  $$(".zone").forEach((el) => el.setAttribute("aria-pressed", String(el.dataset.code === code)));
  renderTempChart();
}

// ------------------------------------------------------------------ charts
function chartDefaults() {
  Chart.defaults.color = C.frost;
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  Chart.defaults.font.size = 12;
  Chart.defaults.borderColor = C.grid;
  Chart.defaults.plugins.tooltip.backgroundColor = "rgba(10,30,50,.94)";
  Chart.defaults.plugins.tooltip.borderColor = "rgba(200,235,255,.18)";
  Chart.defaults.plugins.tooltip.borderWidth = 1;
  Chart.defaults.plugins.tooltip.padding = 10;
  Chart.defaults.plugins.tooltip.cornerRadius = 10;
}

function makeTempChart() {
  const src = () => state.sources.find((s) => s.code === state.source);
  state.charts.temp = new Chart($("#temp-chart"), {
    type: "line",
    data: { labels: [], datasets: [
      { label: "Max limit", data: [], borderColor: "rgba(67,220,156,.55)", borderDash: [5, 5], borderWidth: 1, pointRadius: 0, fill: false, backgroundColor: "rgba(67,220,156,.08)" },
      { label: "Min limit", data: [], borderColor: "rgba(67,220,156,.55)", borderDash: [5, 5], borderWidth: 1, pointRadius: 0, fill: false },
      { label: "Temperature", data: [], borderWidth: 2.2, pointRadius: 0, pointHoverRadius: 4, tension: 0.3, borderColor: C.glacier,
        segment: { borderColor: (ctx) => { const s = src(); return s && !inRange(ctx.p1.parsed.y, s.lo, s.hi) ? C.bad : C.glacier; } } },
    ] },
    options: {
      animation: false, maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${Number(c.parsed.y).toFixed(2)} °C` } } },
      scales: { x: { ticks: { maxTicksLimit: 7, maxRotation: 0 }, grid: { display: false } }, y: { grace: "8%", ticks: { callback: (v) => `${v}°` } } },
    },
  });
}

function renderTempChart() {
  const s = state.sources.find((x) => x.code === state.source);
  const pts = state.readings[state.source] || [];
  const ch = state.charts.temp;
  const hasMin = s && s.lo !== null && s.lo !== undefined;
  ch.data.labels = pts.map((p) => clock(p.ts));
  ch.data.datasets[0].data = s ? pts.map(() => s.hi) : [];
  ch.data.datasets[0].fill = hasMin ? "+1" : "start"; // the green band between the limits
  ch.data.datasets[1].data = hasMin ? pts.map(() => s.lo) : [];
  ch.data.datasets[2].data = pts.map((p) => p.temperature);
  ch.data.datasets[2].label = s ? s.name : state.source;
  ch.update();
  $("#chart-title").textContent = s ? `${s.name}, last 30 minutes` : "Temperature, last 30 minutes";
  const out = s ? pts.filter((p) => !inRange(p.temperature, s.lo, s.hi)).length : 0;
  $("#chart-sub").textContent = s
    ? `${pts.length} readings. Green band: HACCP limits (${limits(s.lo, s.hi)}).${out ? ` ${out} outside, drawn in red.` : ""}`
    : "";
}

function upsertChart(key, sel, type, labels, datasets, options) {
  const ch = state.charts[key];
  if (ch) {
    ch.data.labels = labels;
    ch.data.datasets.forEach((d, i) => { d.data = datasets[i].data; });
    ch.update();
    return;
  }
  state.charts[key] = new Chart($(sel), {
    type, data: { labels, datasets },
    options: { animation: { duration: 500 }, maintainAspectRatio: false, plugins: { legend: { display: false } }, ...options },
  });
}

function renderStats(s) {
  const rows = s.per_source.map((r) => {
    const pct = r.in_range_pct;
    const color = pct === null ? C.off : pct >= 95 ? C.ok : pct >= 80 ? C.warn : C.bad;
    const meter = pct === null ? '<span class="dim">No data yet</span>'
      : `<div class="meter" style="--c:${color}"><div class="meter-bar"><span style="width:${pct}%"></span></div><b>${pct}%</b></div>`;
    return `<tr><td>${esc(r.name)}</td><td class="dim">${esc(limits(r.min_limit, r.max_limit))}</td>
      <td class="num">${fmtT(r.min)}</td><td class="num">${fmtT(r.avg)}</td><td class="num">${fmtT(r.max)}</td>
      <td class="num">${esc(r.readings)}</td><td>${meter}</td></tr>`;
  });
  $("#stats-table tbody").innerHTML = rows.join("") || '<tr><td colspan="7" class="empty">No readings in this window yet.</td></tr>';

  const kinds = Object.keys(KIND_LABELS);
  upsertChart("kind", "#alerts-kind-chart", "bar", kinds.map((k) => KIND_LABELS[k]), [{
    data: kinds.map((k) => s.alerts_by_kind_24h[k] || 0), backgroundColor: [C.bad, "#ff9f6b", C.off, C.warn], borderRadius: 6, barThickness: 16 }],
  { indexAxis: "y", scales: { x: { beginAtZero: true, ticks: { precision: 0 } }, y: { grid: { display: false } } } });

  const b = s.batches_by_status;
  upsertChart("batches", "#batches-chart", "doughnut", ["OK", "Expiring soon", "Expired"], [{
    data: [b.ok, b.soon, b.expired], backgroundColor: [C.ok, C.warn, C.bad], borderColor: "rgba(7,21,38,.9)", borderWidth: 3, hoverOffset: 6 }],
  { cutout: "66%", plugins: { legend: { display: true, position: "right", labels: { boxWidth: 10, boxHeight: 10, usePointStyle: true } } } });

  upsertChart("hour", "#alerts-hour-chart", "bar", s.alerts_per_hour.labels.map((x) => clock(x, false)), [{
    data: s.alerts_per_hour.values, backgroundColor: "rgba(111,211,234,.55)", hoverBackgroundColor: C.glacier, borderRadius: 6 }],
  { scales: { y: { beginAtZero: true, ticks: { precision: 0 } }, x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkipPadding: 12 } } } });
}

// ------------------------------------------------------------------ map
function makeMap() {
  const map = L.map("map", { scrollWheelZoom: false, zoomControl: true }).fitBounds(ROUTE, { padding: [36, 36] });
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "© OpenStreetMap contributors" }).addTo(map);
  L.polyline(ROUTE, { color: C.glacier, weight: 10, opacity: 0.15 }).addTo(map);
  L.polyline(ROUTE, { color: C.glacier, weight: 3, opacity: 0.9, dashArray: "2 8", lineCap: "round" }).addTo(map);
  const end = (p, name) => L.circleMarker(p, { radius: 6, weight: 2, color: "#fff", fillColor: C.glacier, fillOpacity: 1 }).addTo(map)
    .bindTooltip(name, { direction: "bottom", offset: [0, 8] });
  end(ROUTE[0], "Warehouse, Khenchela");
  end(ROUTE[ROUTE.length - 1], "Shop, Batna");
  state.map = map;
}

function renderTruck(trucks) {
  const t = trucks[0];
  if (!t) return;
  state.delivery = t.delivery ? t.delivery.code : null;
  $("#delivery-info").textContent = t.delivery
    ? `${t.delivery.code}: ${t.delivery.origin} to ${t.delivery.destination}, cargo at ${fmtT(t.last_temp)}`
    : `${t.name} has no delivery in progress`;
  if (t.lat === null || t.lon === null) return;
  const html = `<b>${esc(t.name)}</b><br>Cargo ${fmtT(t.last_temp)} (limits ${esc(limits(t.min_temp, t.max_temp))})<br>Speed ${esc(t.speed_kmh ?? 0)} km/h`;
  const icon = L.divIcon({ className: "", html: `<div class="truck-pin ${esc(t.status)}"></div>`, iconSize: [22, 22], iconAnchor: [11, 11] });
  if (!state.truck) {
    state.truck = L.marker([t.lat, t.lon], { icon, keyboard: true, title: t.name }).addTo(state.map).bindPopup(html);
  } else {
    state.truck.setLatLng([t.lat, t.lon]).setIcon(icon).setPopupContent(html);
  }
  const { done, total } = routeProgress(ROUTE, [t.lat, t.lon]);
  const left = Math.max(0, total - done);
  $("#trip").hidden = false;
  $("#trip-fill").style.width = `${Math.min(100, (100 * done) / total).toFixed(1)}%`;
  $("#trip-done").textContent = `${done.toFixed(0)} of ${total.toFixed(0)} km`;
  const eta = t.speed_kmh > 1 ? Math.round((left / t.speed_kmh) * 60) : null;
  $("#trip-eta").textContent = left < 0.5 ? "Arrived" : eta === null ? "Stopped" : `About ${eta} min to Batna`;
}

// ------------------------------------------------------------------ alerts
function renderAlerts(alerts) {
  if (state.seenAlerts) {
    for (const a of alerts.filter((x) => !state.seenAlerts.has(x.id)).slice(0, 3)) {
      toast(`${KIND_LABELS[a.kind] || a.kind} on ${a.source}`, a.message, a.severity === "critical" ? "bad" : "warn");
    }
  }
  state.seenAlerts = new Set(alerts.map((a) => a.id));
  $("#alerts-count").textContent = alerts.length ? `${alerts.length} open, newest first` : "Nothing to resolve";
  $("#alerts-table tbody").innerHTML = alerts.map((a) => `
    <tr><td><span class="tag ${a.severity === "critical" ? "bad" : "warn"}">${esc(KIND_LABELS[a.kind] || a.kind)}</span>
      <div class="dim">${esc(clock(a.created_at))}</div></td>
      <td><b>${esc(a.source)}</b> <span class="dim">${esc(a.message)}</span></td>
      <td class="num"><button type="button" class="btn ghost small" data-resolve="${a.id}">Resolve</button></td></tr>`).join("")
    || '<tr><td colspan="3" class="empty">No open alerts. Every reading is within its limits.</td></tr>';
}

$("#alerts-table").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-resolve]");
  if (!btn) return;
  btn.disabled = true;
  try {
    await api(`/alerts/${btn.dataset.resolve}/resolve`, { method: "POST" });
    toast("Alert resolved", "It stays in the history and in Grafana.");
    refresh();
  } catch (err) {
    btn.disabled = false;
    toast("Could not resolve the alert", err.message, "bad");
  }
});

// ------------------------------------------------------------------ batches
function renderBatches(batches) {
  const label = { ok: ["ok", "OK"], soon: ["warn", "Expires soon"], expired: ["bad", "Expired"] };
  $("#batches-table tbody").innerHTML = batches.map((b) => {
    const [cls, txt] = label[b.status];
    const onTruck = b.location.startsWith("Delivery");
    const action = onTruck || !state.delivery ? ""
      : `<button type="button" class="btn ghost small" data-load="${esc(b.lot_code)}" title="Load this batch on delivery ${esc(state.delivery)}">Load on truck</button>`;
    return `<tr><td><code>${esc(b.lot_code)}</code></td><td>${esc(b.product)}</td><td class="num">${esc(b.quantity)}</td>
      <td class="dim">${esc(b.location)}</td>
      <td><span class="tag ${cls}">${txt}</span>${b.cold_chain_breach ? ' <span class="tag bad" title="The cold chain broke while this batch was stored or transported">Breach</span>' : ""}
        <div class="dim">${esc(b.expiry_date)}, ${esc(daysText(b.days_left))}</div></td>
      <td class="num">${action}</td></tr>`;
  }).join("") || '<tr><td colspan="6" class="empty">No batch yet. Add one with New batch.</td></tr>';
}

$("#batches-table").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-load]");
  if (!btn) return;
  btn.disabled = true;
  try {
    await api(`/deliveries/${encodeURIComponent(state.delivery)}/batches/${encodeURIComponent(btn.dataset.load)}`, { method: "POST" });
    toast("Batch loaded", `${btn.dataset.load} is now on delivery ${state.delivery}.`);
    refresh();
  } catch (err) {
    btn.disabled = false;
    toast("Shipping blocked", err.message, "bad"); // HACCP rule: expired batches stay in the warehouse
  }
});

// ------------------------------------------------------------------ dialogs (new batch, new product)
function openDialog(id, prepare) {
  const dlg = $(id);
  $(".form-msg", dlg).textContent = "";
  prepare?.(dlg);
  dlg.showModal();
  $("input, select", dlg).focus();
}
$$("dialog [data-close]").forEach((b) => b.addEventListener("click", () => b.closest("dialog").close()));

$("#open-batch").addEventListener("click", async () => {
  let products = [];
  try { products = await api("/products"); } catch (err) { toast("Could not load the products", err.message, "bad"); return; }
  openDialog("#batch-dialog", (dlg) => {
    $("#batch-product").innerHTML = products.map((p) => `<option>${esc(p.name)}</option>`).join("");
    $("#batch-equipment").innerHTML = '<option value="">Not stored yet</option>'
      + state.equipment.map((e) => `<option value="${esc(e.code)}">${esc(e.name)}</option>`).join("");
    const f = $("#batch-form");
    const today = new Date();
    if (!f.production_date.value) f.production_date.value = iso(today);
    if (!f.expiry_date.value) f.expiry_date.value = iso(new Date(today.getTime() + 7 * 864e5));
  });
});
$("#open-product").addEventListener("click", () => openDialog("#product-dialog"));

async function submitDialog(e, path, build, done) {
  e.preventDefault();
  const form = e.target;
  const btn = $('button[type="submit"]', form);
  btn.disabled = true;
  try {
    const out = await api(path, { method: "POST", body: JSON.stringify(build(Object.fromEntries(new FormData(form)))) });
    form.closest("dialog").close();
    form.reset();
    done(out);
    refresh();
  } catch (err) {
    $(".form-msg", form).textContent = err.message;
  } finally {
    btn.disabled = false;
  }
}

$("#batch-form").addEventListener("submit", (e) => submitDialog(e, "/batches",
  (b) => ({ ...b, quantity: Number(b.quantity), equipment: b.equipment || null }),
  (b) => toast("Batch added", `${b.lot_code}: ${b.product}, expires ${daysText(b.days_left)}.`)));
$("#product-form").addEventListener("submit", (e) => submitDialog(e, "/products", (p) => p,
  (p) => toast("Product added", `${p.name} can now be used in a new batch.`)));

// ------------------------------------------------------------------ inspections
function renderInspections(items) {
  $("#inspections-table tbody").innerHTML = items.map((i) => `
    <tr><td>${esc(i.inspection_date)}</td><td>${esc(i.equipment)}</td><td class="num">${fmtT(i.observed_temperature)}</td>
      <td><span class="tag ${i.compliant ? "ok" : "bad"}">${i.compliant ? "Compliant" : "Not compliant"}</span></td>
      <td>${esc(i.inspector)}</td><td class="dim">${esc(i.notes)}</td></tr>`).join("")
    || '<tr><td colspan="6" class="empty">No check recorded yet. Record the first one above.</td></tr>';
}

$("#inspection-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  const body = Object.fromEntries(new FormData(form));
  body.observed_temperature = Number(body.observed_temperature);
  try {
    const i = await api("/inspections", { method: "POST", body: JSON.stringify(body) });
    toast(i.compliant ? "Check recorded: compliant" : "Check recorded: not compliant",
      `${i.equipment} at ${fmtT(i.observed_temperature)}.`, i.compliant ? "ok" : "bad");
    form.reset();
    renderInspections(await api("/inspections"));
  } catch (err) {
    toast("Could not record the check", err.message, "bad");
  }
});

$("#window-picker").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  state.hours = Number(b.dataset.h);
  $$("#window-picker button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  refresh();
});

// ------------------------------------------------------------------ main loop
function setChip(id, ok, label) {
  const el = $(id);
  el.className = `chip ${ok ? "ok" : "bad"}`;
  el.lastChild.textContent = label;
}

async function refresh() {
  if (state.busy) return;
  state.busy = true;
  try {
    const [health, equipment, trucks, stats, alerts, batches] = await Promise.all([
      api("/health"), api("/equipment"), api("/trucks"), api(`/stats?hours=${state.hours}`), api("/alerts"), api("/batches"),
    ]);
    state.equipment = equipment;
    state.sources = [
      ...equipment.map((e) => ({ code: e.code, name: e.name, short: e.name, sub: e.location, status: e.status, temp: e.last_temp, lo: e.min_temp, hi: e.max_temp, seen: e.last_seen })),
      ...trucks.map((t) => ({ code: t.code, name: t.name, short: t.name, sub: t.delivery ? `Delivery ${t.delivery.code}, ${t.speed_kmh ?? 0} km/h` : "No delivery", status: t.status, temp: t.last_temp, lo: t.min_temp, hi: t.max_temp, seen: t.last_seen })),
    ];
    const series = await Promise.all(state.sources.map((s) => api(`/readings?source=${encodeURIComponent(s.code)}&minutes=30`).catch(() => [])));
    state.sources.forEach((s, i) => { state.readings[s.code] = series[i]; });

    setChip("#conn-api", true, "API");
    setChip("#conn-mqtt", health.mqtt_connected !== false, health.mqtt_connected === false ? "MQTT down" : "MQTT");
    renderVerdict(stats.kpis, alerts);
    renderThermos();
    renderZones();
    renderTempChart();
    renderTruck(trucks);
    renderStats(stats);
    renderAlerts(alerts);
    renderBatches(batches);
    const sel = $("#insp-equipment");
    if (!sel.options.length) sel.innerHTML = equipment.map((e) => `<option value="${esc(e.code)}">${esc(e.name)}</option>`).join("");
    $("#updated").textContent = `Updated at ${new Date().toLocaleTimeString()}, refreshed every ${REFRESH_MS / 1000} seconds.`;
  } catch (err) {
    setChip("#conn-api", false, "API unreachable");
    $("#verdict").dataset.level = "wait";
    $("#verdict-label").textContent = "No data";
    $("#verdict-title").textContent = "The API does not answer";
    $("#verdict-detail").textContent = "Check that the api container is running: docker compose ps";
    console.error(err);
  } finally {
    state.busy = false;
  }
}

chartDefaults();
makeTempChart();
makeMap();
refresh();
api("/inspections").then(renderInspections).catch(() => {});
setInterval(refresh, REFRESH_MS);
