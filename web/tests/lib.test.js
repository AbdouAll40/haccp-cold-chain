// Unit tests of the dashboard helpers. Run with: npm test (node --test)
const test = require("node:test");
const assert = require("node:assert/strict");
const HL = require("../lib.js");

const ROUTE = [[35.4358, 7.1433], [35.46, 6.93], [35.49, 6.65], [35.52, 6.40], [35.5559, 6.1741]];

test("escapes HTML so names from the API cannot inject markup", () => {
  assert.equal(HL.esc('<img src=x onerror="a">'), "&lt;img src=x onerror=&quot;a&quot;&gt;");
  assert.equal(HL.esc(null), "");
});

test("formats temperatures and limits", () => {
  assert.equal(HL.fmtT(3.456), "3.5 °C");
  assert.equal(HL.fmtT(null), "–");
  assert.equal(HL.limits(0, 4), "0 to 4 °C");
  assert.equal(HL.limits(null, -18), "≤ -18 °C");
});

test("checks HACCP ranges, freezers have no minimum", () => {
  assert.ok(HL.inRange(2, 0, 4));
  assert.ok(!HL.inRange(4.1, 0, 4));
  assert.ok(!HL.inRange(-0.5, 0, 4));
  assert.ok(HL.inRange(-30, null, -18));
  assert.ok(!HL.inRange(-17, null, -18));
  assert.ok(!HL.inRange(null, 0, 4));
});

test("writes relative times and expiry days", () => {
  const now = Date.parse("2026-11-30T10:00:00Z");
  assert.equal(HL.agoText("2026-11-30T09:59:50Z", now), "10 s ago");
  assert.equal(HL.agoText("2026-11-30T09:55:00Z", now), "5 min ago");
  assert.equal(HL.agoText(null, now), "never");
  assert.equal(HL.daysText(0), "today");
  assert.equal(HL.daysText(1), "in 1 day");
  assert.equal(HL.daysText(-3), "3 days ago");
});

test("gauge scale keeps the band inside and clamps values", () => {
  const s = HL.gaugeScale(0, 4);
  assert.ok(s.min < 0 && s.max > 4);
  const f = HL.gaugeScale(null, -18);
  assert.deepEqual(f, { min: -28, max: -8 });
  assert.equal(HL.fraction(100, 0, 10), 1);
  assert.equal(HL.fraction(-5, 0, 10), 0);
  assert.equal(HL.fraction(5, 0, 10), 0.5);
});

test("sparkline path fits the box", () => {
  const d = HL.sparkPath([1, 2, 3], 100, 20, 0);
  assert.equal(d, "M0.0 20.0 L50.0 10.0 L100.0 0.0");
  assert.equal(HL.sparkPath([1], 100, 20), "");
  assert.equal(HL.sparkPath([2, 2, 2], 100, 20, 0), "M0.0 10.0 L50.0 10.0 L100.0 10.0");
});

test("route progress follows the Khenchela to Batna route", () => {
  const start = HL.routeProgress(ROUTE, ROUTE[0]);
  const end = HL.routeProgress(ROUTE, ROUTE[4]);
  const mid = HL.routeProgress(ROUTE, ROUTE[2]);
  assert.ok(start.total > 80 && start.total < 110, `total ${start.total}`);
  assert.equal(start.done, 0);
  assert.ok(Math.abs(end.done - end.total) < 0.01);
  assert.ok(mid.done > 0.3 * mid.total && mid.done < 0.7 * mid.total);
});

test("overall status puts out-of-range zones first", () => {
  const kpis = { critical_alerts: 0, open_alerts: 0, batches_expired: 0 };
  const ok = [{ name: "Fridge 1", status: "ok", temp: 3, lo: 0, hi: 4 }];
  assert.equal(HL.overallStatus(kpis, ok).level, "ok");
  const bad = [...ok, { name: "Freezer 1", status: "alert", temp: -10, lo: null, hi: -18 }];
  const s = HL.overallStatus({ ...kpis, open_alerts: 1 }, bad);
  assert.equal(s.level, "bad");
  assert.match(s.detail, /Freezer 1 is at -10.0 °C/);
  const warn = HL.overallStatus({ ...kpis, batches_expired: 1 }, ok);
  assert.equal(warn.level, "warn");
  assert.match(warn.detail, /1 expired batch to remove/);
  assert.equal(HL.overallStatus({ ...kpis, critical_alerts: 2 }, ok).level, "bad");
  const crit = HL.overallStatus({ ...kpis, critical_alerts: 1 }, ok, "Chicken lot CHK-087 expired on 2026-11-29");
  assert.equal(crit.detail, "Chicken lot CHK-087 expired on 2026-11-29.");
});
