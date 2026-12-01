/* Pure helpers of the dashboard: no DOM, no network, so they run in Node tests (web/tests). */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HL = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const isNum = (v) => typeof v === "number" && Number.isFinite(v);

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  /** "4.2 °C", or an en dash when there is no value. */
  function fmtT(v, digits = 1) {
    return isNum(v) ? `${v.toFixed(digits)} °C` : "–";
  }

  /** HACCP limits as text: "0 to 4 °C", or "≤ -18 °C" for a freezer (no minimum). */
  function limits(lo, hi) {
    if (!isNum(hi)) return "–";
    return isNum(lo) ? `${lo} to ${hi} °C` : `≤ ${hi} °C`;
  }

  /** Is a temperature inside the HACCP limits (a missing minimum means no lower bound)? */
  function inRange(v, lo, hi) {
    return isNum(v) && v <= hi && (!isNum(lo) || v >= lo);
  }

  function agoText(iso, now = Date.now()) {
    if (!iso) return "never";
    const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
    if (s < 60) return `${s} s ago`;
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    return `${Math.round(s / 3600)} h ago`;
  }

  /** Days until expiry as words: "in 3 days", "today", "2 days ago". */
  function daysText(days) {
    if (days === 0) return "today";
    const n = Math.abs(days);
    const unit = n === 1 ? "day" : "days";
    return days > 0 ? `in ${n} ${unit}` : `${n} ${unit} ago`;
  }

  /**
   * Scale of a gauge: the HACCP band with some margin on both sides, so a value
   * just outside the limits is still visible. Freezers have no minimum.
   */
  function gaugeScale(lo, hi) {
    if (isNum(lo)) {
      const margin = Math.max(4, (hi - lo) * 0.8);
      return { min: lo - margin, max: hi + margin };
    }
    return { min: hi - 10, max: hi + 10 };
  }

  /** Position of v on [min, max], clamped to [0, 1]. */
  function fraction(v, min, max) {
    if (!isNum(v) || max <= min) return 0;
    return Math.min(1, Math.max(0, (v - min) / (max - min)));
  }

  /** SVG path ("M x y L x y ...") of a sparkline fitted into a w x h box. */
  function sparkPath(values, w, h, pad = 2) {
    const pts = values.filter(isNum);
    if (pts.length < 2) return "";
    let lo = Math.min(...pts);
    let hi = Math.max(...pts);
    if (hi - lo < 0.5) { lo -= 0.25; hi += 0.25; }
    const step = (w - 2 * pad) / (pts.length - 1);
    return pts.map((v, i) => {
      const x = pad + i * step;
      const y = pad + (h - 2 * pad) * (1 - (v - lo) / (hi - lo));
      return `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
    }).join(" ");
  }

  /** Distance in km between two [lat, lon] points (haversine). */
  function distanceKm([lat1, lon1], [lat2, lon2]) {
    const rad = Math.PI / 180;
    const dLat = (lat2 - lat1) * rad;
    const dLon = (lon2 - lon1) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.sqrt(h));
  }

  /**
   * How far along the route a position is: the position is projected on the
   * nearest segment. Returns { done, total } in km.
   */
  function routeProgress(route, pos) {
    let total = 0;
    let best = { d: Infinity, along: 0 };
    for (let i = 0; i < route.length - 1; i++) {
      const a = route[i];
      const b = route[i + 1];
      const seg = distanceKm(a, b);
      const vx = b[0] - a[0];
      const vy = b[1] - a[1];
      const len2 = vx * vx + vy * vy;
      const t = len2 ? Math.min(1, Math.max(0, ((pos[0] - a[0]) * vx + (pos[1] - a[1]) * vy) / len2)) : 0;
      const proj = [a[0] + t * vx, a[1] + t * vy];
      const d = distanceKm(pos, proj);
      if (d < best.d) best = { d, along: total + t * seg };
      total += seg;
    }
    return { done: best.along, total };
  }

  /**
   * The one-line verdict at the top of the page. Level "bad" when a zone or a
   * truck is out of range or a critical alert is open, "warn" when something
   * needs a look (offline sensor, open alert, expired batch), else "ok".
   */
  function overallStatus(kpis, sources, criticalMessage = "") {
    const out = sources.filter((s) => s.status === "alert");
    const offline = sources.filter((s) => s.status === "offline");
    const list = (items) => items.map((s) => s.name).join(", ");
    if (out.length) {
      const s = out[0];
      const detail = out.length === 1
        ? `${s.name} is at ${fmtT(s.temp)}, outside its limits (${limits(s.lo, s.hi)}).`
        : `${list(out)} are outside their limits.`;
      return { level: "bad", title: out.length === 1 ? "One zone needs action" : `${out.length} zones need action`, detail };
    }
    if (kpis.critical_alerts) {
      return { level: "bad", title: "Critical alert open", detail: criticalMessage
      ? `${criticalMessage}.${kpis.critical_alerts > 1 ? ` ${kpis.critical_alerts - 1} more critical alert${kpis.critical_alerts > 2 ? "s" : ""} below.` : ""}`
      : `${kpis.critical_alerts} critical alert${kpis.critical_alerts > 1 ? "s" : ""} waiting for a check.` };
    }
    const notes = [];
    if (offline.length) notes.push(`${list(offline)} ${offline.length > 1 ? "are" : "is"} silent`);
    if (kpis.open_alerts) notes.push(`${kpis.open_alerts} open alert${kpis.open_alerts > 1 ? "s" : ""}`);
    if (kpis.batches_expired) notes.push(`${kpis.batches_expired} expired batch${kpis.batches_expired > 1 ? "es" : ""} to remove`);
    if (notes.length) {
      return { level: "warn", title: "Cold chain holding, with things to check", detail: `${notes.join("; ")}.` };
    }
    return { level: "ok", title: "Cold chain under control", detail: `All ${sources.length} sensors are within HACCP limits.` };
  }

  return { esc, fmtT, limits, inRange, agoText, daysText, gaugeScale, fraction, sparkPath, distanceKm, routeProgress, overallStatus };
});
