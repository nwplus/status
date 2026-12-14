import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { extname, join, resolve, sep } from "node:path";

const require = createRequire(resolve(".build/status-page/package.json"));
const { chromium } = require("playwright");
const dir = resolve(".build/status-page/__sapper__/export");
const config = JSON.parse(await readFile(".upptimerc.yml", "utf8"));
const statusHistory = JSON.parse(await readFile(join(dir, "status-history.json"), "utf8"));
const responseHistory = JSON.parse(await readFile(join(dir, "response-times.json"), "utf8"));
const monitoringRecord = JSON.parse(await readFile("history/monitoring.json", "utf8"));
const exportedManifest = JSON.parse(await readFile(join(dir, "monitoring.json"), "utf8"));
const trustedPublisher = ["grafana-cloud-status-publisher/v1", "upptime-legacy-fallback/v1"].includes(monitoringRecord.publisher);
if (trustedPublisher && monitoringRecord.publisherVersion === 1 && Number.isInteger(monitoringRecord.publisherWindowKey)) {
  assert.deepEqual(exportedManifest, {
    publisher: monitoringRecord.publisher,
    publisherVersion: monitoringRecord.publisherVersion,
    publisherWindowKey: monitoringRecord.publisherWindowKey,
    summarySha256: monitoringRecord.summarySha256,
    responseHistorySha256: monitoringRecord.responseHistorySha256,
    availabilityHistorySha256: monitoringRecord.availabilityHistorySha256,
    ...(monitoringRecord.errorHistorySha256 === undefined ? {} : {errorHistorySha256: monitoringRecord.errorHistorySha256}),
    ...(monitoringRecord.errorHistoryCollectionState === undefined ? {} : {errorHistoryCollectionState: monitoringRecord.errorHistoryCollectionState}),
  });
} else {
  assert.deepEqual(exportedManifest, {});
}
const monitoringHistory = monitoringRecord.availabilityHistory;
assert.deepEqual(statusHistory, monitoringHistory);
const availabilityHistoryText = JSON.stringify(statusHistory);
const responseHistoryText = JSON.stringify(responseHistory);
const availabilityHistorySha256 = createHash("sha256").update(availabilityHistoryText).digest("hex");
const responseHistorySha256 = createHash("sha256").update(responseHistoryText).digest("hex");
const prefix = config["status-website"].baseUrl || "";
const publicSite = config["status-website"].cname
  ? `https://${config["status-website"].cname}${prefix}`
  : `https://${config.owner}.github.io/${config.repo}`;
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json" };
const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    if (!pathname.startsWith(`${prefix}/`)) { res.writeHead(404).end(); return; }
    const relative = pathname.slice(prefix.length + 1) || "index.html";
    let file = resolve(dir, relative);
    if (!file.startsWith(dir + sep)) { res.writeHead(404).end(); return; }
    let body;
    try { body = await readFile(file); }
    catch { file = join(dir, "404.html"); body = await readFile(file); }
    res.writeHead(200, { "content-type": mime[extname(file)] || "application/octet-stream" }).end(body);
  } catch { res.writeHead(500).end(); }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, channel: "chrome" });
const errors = [];
let fresh = true;
let rateLimited = false;
let missingSummary = false;
let useExportedSnapshot = false;
let periodFixture = false;
let homeHistoryFixture = "";
let detailPublication = false;
let timeBoundaryFixture = false;
let homeLatestLagMs = 0;
let graphStatusFixture = false;
let cardStatusFixture = "up";
const artifactLatency = JSON.parse(await readFile(join(dir, "dated-response-times.json"), "utf8"));
let historyFixture = "valid";
let commitsRequests = 0;
const publishedAt = Date.parse(monitoringRecord.checkedAt);
let fixtureNow = publishedAt;
const hostileComment = '<img src=x onerror="window.statusPageXss=true">[click](javascript:alert(1))';
let page;
try {
  // Browser routing cannot intercept service-worker fetches to the mocked Pages host.
  const context = await browser.newContext({ serviceWorkers: "block", timezoneId: "America/New_York" });
  await context.route(`${publicSite}/**`, async (route) => {
    const target = new URL(route.request().url());
    if (target.pathname.endsWith("/status-history.json") && historyFixture !== "valid") {
      const body = historyFixture === "partial" ? JSON.stringify({ [config.sites[0].slug]: [{ status: "up" }] }) : "{";
      await route.fulfill({ status: 200, contentType: "application/json", body }); return;
    }
    if (target.pathname.endsWith("/response-times.json") && historyFixture !== "valid") {
      const body = historyFixture === "partial" ? JSON.stringify({ [config.sites[0].slug]: [120] }) : "{";
      await route.fulfill({ status: 200, contentType: "application/json", body }); return;
    }
    if (target.pathname.endsWith("/status-snapshot.json") && !useExportedSnapshot) {
      if (missingSummary) { await route.fulfill({status: 404}); return; }
      const allSummary = config.sites.map((site) => ({ ...site, icon: `${origin}${prefix}/nwplus-logo.svg`, status: cardStatusFixture, uptime: "100%", uptimeDay: "100%", uptimeWeek: "98%", uptimeMonth: "97%", time: 120, timeDay: 120, timeWeek: 145, timeMonth: 180 }));
      const summary = allSummary;
      const raw = JSON.stringify(summary);
      const checkedAt = new Date(fresh ? fixtureNow : publishedAt).toISOString();
      const heartbeat = {
        publisher: "grafana-cloud-status-publisher/v1",
        publisherVersion: 1,
        publisherWindowKey: 42,
        checkedAt,
        summarySha256: createHash("sha256").update(raw).digest("hex"),
        responseHistorySha256,
        availabilityHistorySha256,
        sites: summary.map((site) => ({
          ...site,
          ...config.monitoring.sites.find((entry) => entry.slug === site.slug),
          checkedAt,
        })),
      };
      const { checkedAt: _checkedAt, sites: _sites, ...manifest } = heartbeat;
      const periodDays = homeHistoryFixture === "mixed" ? [10 / 1440, 5 / 1440, 0] : homeHistoryFixture === "empty" ? [400] : homeHistoryFixture === "dense" ? [3, ...Array.from({length: 40}, (_, i) => i * 5 / 1440)].reverse() : detailPublication ? [0.25, 0] : graphStatusFixture ? [0.75, 0.5, 0.25, 0] : timeBoundaryFixture === "six-hour" ? [0.25] : timeBoundaryFixture ? [1.25, homeLatestLagMs / 86400000] : [400, 45, 12, 3, 0.25];
      const periodBase = detailPublication ? fixtureNow : timeBoundaryFixture || graphStatusFixture ? fixtureNow : publishedAt;
      const times = periodDays.map((days) => new Date(periodBase - days * 86400000).toISOString());
      const chartRows = (make) => Object.fromEntries(config.sites.map(({slug}) => [slug, times.map(make)]));
      const datedResponseTimes = periodFixture ? chartRows((checkedAt, index) => ({checkedAt, ms: 125 + (detailPublication ? index * 40 : 0)})) : artifactLatency;
      const availability = periodFixture ? chartRows((checkedAt, index) => ({checkedAt, status: homeHistoryFixture === "mixed" ? ["down", "degraded", "up"][index] : graphStatusFixture ? ["up", "degraded", "down", "unknown"][index] : "up"})) : statusHistory;
      const availabilityHistoryText = JSON.stringify(availability);
      heartbeat.availabilityHistorySha256 = manifest.availabilityHistorySha256 = createHash("sha256").update(availabilityHistoryText).digest("hex");
      manifest.datedResponseTimesSha256 = createHash("sha256").update(JSON.stringify(datedResponseTimes)).digest("hex");
      await route.fulfill({json: {summaryText: raw, heartbeat, manifest, datedResponseTimes,
        availabilityHistoryText: historyFixture !== "malformed" ? availabilityHistoryText : "{",
        responseHistoryText: JSON.stringify(responseHistory)}});
      return;
    }
    const response = await fetch(`${origin}${target.pathname}${target.search}`);
    await route.fulfill({ status: response.status, contentType: response.headers.get("content-type"), body: Buffer.from(await response.arrayBuffer()) });
  });
  await context.addInitScript(() => {
    window.chartTickLabels = new Set();
    window.chartStrokeStyles = new Set();
    window.chartFillStyles = new Set();
    const draw = CanvasRenderingContext2D.prototype.fillText;
    const stroke = CanvasRenderingContext2D.prototype.stroke;
    const fill = CanvasRenderingContext2D.prototype.fill;
    CanvasRenderingContext2D.prototype.fillText = function(text, ...args) {
      if (String(text).includes("PT")) window.chartTickLabels.add(String(text));
      return draw.call(this, text, ...args);
    };
    CanvasRenderingContext2D.prototype.stroke = function(...args) {
      window.chartStrokeStyles.add(String(this.strokeStyle));
      return stroke.apply(this, args);
    };
    CanvasRenderingContext2D.prototype.fill = function(...args) {
      window.chartFillStyles.add(String(this.fillStyle));
      return fill.apply(this, args);
    };
  });
  page = await context.newPage();
  await page.clock.install({ time: publishedAt });
  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("https://api.github.com/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/commits")) commitsRequests++;
    let body = [];
    if (url.pathname.includes("/actions/workflows/")) {
      body = { workflow_runs: [{ status: "completed", conclusion: "success", updated_at: new Date(Date.now() - (fresh ? 60_000 : 3_600_000)).toISOString() }] };
    } else if (rateLimited) {
      await route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ message: "API rate limit exceeded" }) }); return;
    } else if (url.pathname.endsWith("/issues/1/comments")) {
      body = [{ id: 123, body: hostileComment, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", user: { login: 'test-user', html_url: 'javascript:alert(1)' }, html_url: 'javascript:alert(1)' }];
    } else if (url.pathname.endsWith("/issues/1")) {
      body = { number: 1, title: "Test incident", state: "closed", body: "", labels: [{name: "status"}], updated_at: "2026-12-01T00:10:00Z", created_at: "2026-12-01T00:00:00Z", closed_at: "2026-12-01T00:10:00Z" };
    }
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
  });
  await context.route("https://raw.githubusercontent.com/**", (route) => route.abort());
  await page.goto(`${origin}${prefix}/`);
  await page.waitForLoadState("networkidle");
  await page.getByText("Monitoring checks completed recently.").waitFor();
  await page.locator(".availability-bar").first().waitFor();
  assert.match(await page.locator("body").evaluate((element) => getComputedStyle(element).fontFamily), /sans-serif/);
  assert.equal(await page.locator(".live-status article.up").count(), config.sites.length);
  assert.equal(await page.locator(".history-link").count(), config.sites.length);
  assert.equal(await page.locator(".availability-bar").count(), config.sites.length);
  assert.equal(await page.locator(".availability-segment").count(), Object.values(statusHistory).flat().length);
  assert.match(await page.locator(".availability-link").first().getAttribute("aria-label"), /oldest to newest/);
  for (const [index, site] of config.sites.entries()) {
    const card = page.locator(".live-status article").nth(index);
    assert.equal(await card.locator(".availability-bar").count(), 1);
    assert.equal(await card.locator(".availability-segment").count(), statusHistory[site.slug].length);
    assert.equal(await card.locator(".data").count(), 1);
    assert.equal(await card.getByText(/Average response time/).count(), 0);
    assert.equal(await card.locator(".history-link").count(), 1);
    assert.match(await card.locator(".availability-link").getAttribute("aria-label"), new RegExp(site.name));
    assert.equal(await card.locator(".availability-segment.up").count(), statusHistory[site.slug].filter((check) => check.status === "up").length);
    assert.equal(await card.evaluate((element) => getComputedStyle(element).borderLeftColor), "rgb(32, 191, 107)");
  }
  assert.match(await page.locator(".availability-link").first().getAttribute("aria-label"), /PT/);
  assert.equal(await page.locator(".sparkline").count(), 0);
  assert.equal(await page.locator(".status-badge").first().evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(22, 101, 52)");
  assert.equal(await page.locator(".availability-segment.up").first().evaluate((element) => getComputedStyle(element).backgroundColor), "rgb(21, 128, 61)");
  const readBorderColors = () => page.evaluate(() => {
    const host = document.createElement("div");
    host.style.position = "absolute";
    host.style.left = "-10000px";
    document.body.append(host);
    const colors = Object.fromEntries(["up", "degraded", "down", "unknown"].map((status) => {
      const card = document.createElement("article");
      card.className = status + " graph";
      host.append(card);
      return [status, getComputedStyle(card).borderLeftColor];
    }));
    host.remove();
    return colors;
  });
  assert.deepEqual(await readBorderColors(), {up: "rgb(32, 191, 107)", degraded: "rgb(247, 183, 49)", down: "rgb(235, 59, 90)", unknown: "rgb(113, 113, 122)"});
  await page.locator(".availability-link").first().focus();
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("availability-link")), true);
  assert.equal(commitsRequests, 0);
  assert.equal(new URL(await page.locator(".history-link").first().getAttribute("href")).pathname, "/history/hackathon-website");
  const desktopCards = await Promise.all([0, 1].map((index) => page.locator(".live-status article").nth(index).boundingBox()));
  assert.ok(desktopCards[0] && desktopCards[1]);
  assert.ok(Math.abs(desktopCards[0].y - desktopCards[1].y) < 2);
  assert.ok(desktopCards[1].x > desktopCards[0].x);
  const lightBackground = await page.locator("body").evaluate((element) => getComputedStyle(element).backgroundColor);
  assert.equal(lightBackground, "rgb(255, 255, 255)");
  await page.getByRole("button", { name: "Dark theme" }).click();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  assert.equal(await page.getByRole("button", { name: "Dark theme" }).getAttribute("aria-pressed"), "true");
  const darkBackground = await page.locator("body").evaluate((element) => getComputedStyle(element).backgroundColor);
  assert.notEqual(darkBackground, lightBackground);
  assert.equal(darkBackground, "rgb(0, 0, 0)");
  assert.equal(await page.locator(".availability-segment.up").first().evaluate((element) => getComputedStyle(element).backgroundColor), "rgb(43, 213, 118)");
  assert.deepEqual(await readBorderColors(), {up: "rgb(32, 191, 107)", degraded: "rgb(247, 183, 49)", down: "rgb(235, 59, 90)", unknown: "rgb(161, 161, 170)"});
  await page.setViewportSize({ width: 390, height: 900 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.equal(await page.locator("body").evaluate((element) => getComputedStyle(element).backgroundColor), "rgb(0, 0, 0)");
  const mobileCards = await Promise.all([0, 1].map((index) => page.locator(".live-status article").nth(index).boundingBox()));
  assert.ok(mobileCards[0] && mobileCards[1]);
  assert.ok(mobileCards[1].y > mobileCards[0].y);
  await page.setViewportSize({ width: 1280, height: 900 });
  assert.equal(await page.evaluate(() => localStorage.getItem("nwplus-theme")), "dark");
  await page.reload();
  await page.getByText("Monitoring checks completed recently.").waitFor();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  assert.equal(await page.getByRole("button", { name: "Dark theme" }).getAttribute("aria-pressed"), "true");
  await page.getByRole("button", { name: "Dark theme" }).click();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
  assert.equal(await page.getByRole("button", { name: "Dark theme" }).getAttribute("aria-pressed"), "false");
  await page.locator(".history-link").first().click();
  await page.getByRole("heading", { name: "nwHacks website" }).waitFor();
  await page.getByRole("heading", { name: "Uptime history" }).waitFor();
  assert.equal(await page.locator(".uptime-history .availability-segment").count(), statusHistory[config.sites[0].slug].length);
  assert.equal(await page.locator(".uptime-history .availability-segment.up").count(), statusHistory[config.sites[0].slug].filter((check) => check.status === "up").length);
  await page.locator("canvas").waitFor();
  assert.equal(await page.locator("canvas").count(), 1);
  await page.waitForFunction(() => window.chartTickLabels.size >= 2);
  await page.getByRole("heading", { name: "Recent response times" }).waitFor();
  assert.match(await page.getByText(/recorded samples/).textContent(), /PT/);
  const period = page.getByLabel("Statistics period");
  const stats = page.locator("label").filter({ has: period }).locator("xpath=following-sibling::dl[1]").locator("dd");
  for (const [window, uptime, latency] of [["Day", "100%", "120ms"], ["Week", "98%", "145ms"], ["Month", "97%", "180ms"], ["Year", "Unknown", "Unknown"]]) {
    await period.selectOption(window);
    assert.equal((await stats.nth(0).textContent()).trim(), uptime);
    assert.equal((await stats.nth(1).textContent()).trim().replace(/\s+/g, ""), latency);
  }
  fresh = false;
  fixtureNow += 21 * 60_000;
  await page.clock.setFixedTime(new Date(fixtureNow));
  await page.clock.fastForward(60_001);
  await page.locator(".tag.unknown").waitFor();
  assert.equal(await page.locator(".tag.unknown").count(), 1);
  assert.equal(await page.locator(".uptime-history .availability-segment").count(), statusHistory[config.sites[0].slug].length);
  fresh = true;
  fixtureNow += 60_000;
  await page.clock.setFixedTime(new Date(fixtureNow));
  await page.clock.fastForward(60_001);
  await page.reload();
  await page.locator(".tag.up").waitFor();
  assert.equal(await page.locator(".tag.unknown").count(), 0);
  await page.goto(`${origin}${prefix}/`);
  await page.getByText("Monitoring checks completed recently.").waitFor();
  historyFixture = "partial";
  await page.reload();
  await page.getByText("Monitoring checks completed recently.").waitFor();
  assert.equal(await page.locator(".live-status .availability-segment").count(), Object.values(statusHistory).flat().length);
  historyFixture = "malformed";
  await page.reload();
  await page.getByText("Monitoring data unavailable; current availability is unknown.").waitFor();
  assert.equal(await page.locator(".availability-bar").count(), 0);
  assert.equal(await page.locator(".sparkline").count(), 0);
  historyFixture = "valid";
  fixtureNow += 60_000;
  await page.clock.setFixedTime(new Date(fixtureNow));
  await page.clock.fastForward(60_001);
  await page.getByText("Monitoring checks completed recently.").waitFor();
  await page.locator(".availability-bar").first().waitFor();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Horizontal overflow at ${width}px`);
    await page.screenshot({ path: `.build/status-${width}.png`, fullPage: true });
  }
  fresh = false;
  fixtureNow += 21 * 60_000;
  await page.clock.setFixedTime(new Date(fixtureNow));
  await page.clock.fastForward(60_001);
  await page.getByText(/Monitoring updates are delayed/).waitFor();
  assert.equal(await page.locator(".live-status article.up").count(), 0);
  assert.deepEqual(await page.locator(".live-status .status-badge").allTextContents(), config.sites.map(() => "unknown"));
  assert.equal(await page.locator(".live-status article.unknown").count(), config.sites.length);
  assert.equal(await page.locator(".availability-bar").count(), config.sites.length);
  await page.locator(".history-link").first().click();
  await page.getByRole("heading", { name: "nwHacks website" }).waitFor();
  assert.equal(await page.locator(".tag.unknown").count(), 1);
  assert.equal(await page.locator(".tag.up").count(), 0);
  assert.equal(await page.locator(".uptime-history .availability-segment").count(), statusHistory[config.sites[0].slug].length);
  await page.goto(`${origin}${prefix}/incident/1`);
  await page.getByText(hostileComment, { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.statusPageXss), undefined);
  assert.equal(await page.locator('article img, article a[href^="javascript:"]').count(), 0);
  rateLimited = true;
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${origin}${prefix}/`);
  await page.getByText("Incident updates unavailable.", {exact: false}).first().waitFor();
  assert.equal(await page.locator("[data-incidents-state=unavailable]").count() > 0, true);
  await page.getByText("Monitoring updates are delayed. Current availability is unknown; values below are last recorded.", {exact: true}).waitFor();
  assert.equal(await page.locator(".live-status article.up").count(), 0);
  assert.equal(await page.locator('input[type="password"], input[name="token"], input[name="personal-access-token"]').count(), 0);
  rateLimited = false;
  missingSummary = true;
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${origin}${prefix}/`);
  await page.getByText("Monitoring data unavailable; current availability is unknown.", { exact: true }).waitFor();
  assert.equal(await page.locator(".live-status article.unknown").count(), config.sites.length);
  assert.equal(await page.locator(".live-status article.up").count(), 0);
  missingSummary = false;
  useExportedSnapshot = true;
  await page.clock.setSystemTime(new Date(monitoringRecord.checkedAt));
  const snapshotResponse = page.waitForResponse((response) => response.url().endsWith("/status-snapshot.json"));
  await page.reload();
  const actualSnapshot = await snapshotResponse;
  assert.equal(actualSnapshot.status(), 200);
  assert.equal(await actualSnapshot.text(), await readFile(join(dir, "status-snapshot.json"), "utf8"));
  await page.getByText("Monitoring checks completed recently.").waitFor();
  assert.equal(await page.locator(".live-status article").count(), config.sites.length);
  assert.equal(await page.locator(".live-status article.unknown").count(), 0);
  useExportedSnapshot = false;
  fresh = true;
  fixtureNow = publishedAt;
  periodFixture = true;
  // Home must use the same dated history and full time domain as the detail charts.
  fixtureNow = publishedAt;
  await page.clock.setFixedTime(new Date(fixtureNow));
  await page.goto(`${origin}${prefix}/`);
  await page.locator(".live-status .availability-link").first().waitFor();
  assert.equal(await page.locator('input[name="d"]').count(), 4);
  assert.equal(await page.locator('#data_all').count(), 0);
  assert.equal(await page.locator('label[for="data_year"]').textContent(), "365d");
  for (const [window, days, count] of [["week", 7, 2], ["day", 1, 1], ["month", 30, 3], ["year", 365, 4]]) {
    await page.locator('label[for="data_' + window + '"]').click();
    for (const card of await page.locator(".live-status article").all()) {
      const chart = card.locator(".availability-link");
      assert.equal(await chart.locator(".availability-segment").count(), count);
      const start = Date.parse(await chart.getAttribute("data-window-start"));
      const end = Date.parse(await chart.getAttribute("data-window-end"));
      assert.equal(end, fixtureNow);
      assert.equal(end - start, days * 86400000);
      const last = chart.locator(".availability-segment").last();
      const expected = (days - 0.25) / days * 100;
      assert.ok(Math.abs(parseFloat(await last.evaluate((el) => el.style.left)) - Math.min(99.8, expected)) < 0.01);
      assert.match(await card.locator(".history-coverage").textContent(), /Blank time is unmeasured/);
      assert.equal(await chart.locator(".availability-bar").evaluate((el) => getComputedStyle(el).position), "relative");
      assert.equal(await last.evaluate((el) => getComputedStyle(el).position), "absolute");
    }
  }
  await page.setViewportSize({width: 390, height: 844});
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({path: ".build/home-ranges-390.png", fullPage: true});
  await page.setViewportSize({width: 1280, height: 900});
  await page.screenshot({path: ".build/home-ranges-1280.png", fullPage: true});
  homeHistoryFixture = "dense";
  await page.reload();
  await page.locator(".live-status .availability-link").first().waitFor();
  assert.equal(await page.locator(".live-status article").first().locator(".availability-segment").count(), 41);
  await page.locator('label[for="data_day"]').click();
  assert.equal(await page.locator(".live-status article").first().locator(".availability-segment").count(), 40);
  const priorHomeEnd = Date.parse(await page.locator(".live-status .availability-link").first().getAttribute("data-window-end"));
  fixtureNow += 60000;
  await page.clock.setFixedTime(new Date(fixtureNow));
  await page.clock.fastForward(60001);
  await page.waitForFunction((prior) => Date.parse(document.querySelector(".live-status .availability-link")?.dataset.windowEnd) > prior, priorHomeEnd);
  assert.equal(await page.locator('#data_day').isChecked(), true);
  homeHistoryFixture = "empty";
  await page.reload();
  await page.getByText("No recorded checks in the selected period.", {exact: true}).first().waitFor();
  assert.equal(await page.locator(".live-status .availability-segment").count(), 0);
  homeHistoryFixture = "mixed";
  await page.reload();
  await page.locator(".live-status .availability-link").first().waitFor();
  for (const width of [390, 1280]) {
    await page.setViewportSize({width, height: 900});
    for (const window of ["week", "year"]) {
      await page.locator('label[for="data_' + window + '"]').click();
      for (const card of await page.locator(".live-status article").all()) {
        const marks = card.locator(".availability-segment");
        assert.equal(await marks.count(), 3);
        const downVisible = await card.locator(".availability-segment.down").evaluate((el) => {
          el.scrollIntoView({ block: "center" });
          const rect = el.getBoundingClientRect();
          return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === el;
        });
        assert.equal(downVisible, true, "A later healthy check must not cover an outage");
        assert.match(await card.locator(".availability-link").getAttribute("aria-label"), /Overlapping marks show the most severe status/);
        assert.match(await card.locator(".availability-link").getAttribute("aria-label"), /1 up, 1 degraded, 1 down/);
      }
    }
  }
  homeHistoryFixture = "";
  for (const {slug} of config.sites) {
    fixtureNow = publishedAt;
    await page.clock.setFixedTime(new Date(fixtureNow));
    await page.goto(`${origin}${prefix}/history/${slug}`);
    await page.evaluate(() => window.chartTickLabels.clear());
    await page.waitForFunction(() => window.chartTickLabels.size >= 2);
    const graph = page.locator("section").filter({ hasText: "Recent response times" });
    for (const [window, days, count] of [["Day", 1, 1], ["Week", 7, 2], ["Month", 30, 3], ["Year", 365, 4], ["Day", 1, 1]]) {
      await page.getByLabel("Statistics period").selectOption(window);
      await page.getByText(`${count} recorded checks in the selected period.`, {exact: false}).waitFor();
      await page.getByText(`${count} recorded samples ·`, {exact: false}).waitFor();
      assert.equal(await page.locator(".uptime-history .availability-segment").count(), count);
      assert.match(await page.locator(".uptime-history .availability-segment").first().getAttribute("title"), /PT: up$/);
      assert.ok((await page.locator(".uptime-history .availability-scale span").allTextContents()).every((label) => label.endsWith(" PT")));
      const start = Date.parse(await graph.getAttribute("data-window-start"));
      const end = Date.parse(await graph.getAttribute("data-window-end"));
      assert.equal(end - start, days * 86400000);
      const availability = page.locator(".uptime-history");
      assert.equal(Date.parse(await availability.getAttribute("data-window-end")) - Date.parse(await availability.getAttribute("data-window-start")), days * 86400000);
      const lastCheck = availability.locator(".availability-segment").last();
      assert.ok(parseFloat(await lastCheck.evaluate((element) => element.style.left)) > 70);
      await lastCheck.focus();
      // Six elapsed hours can cross midnight in the site's calendar, not the visitor's.
      const lastCheckAt = publishedAt - 6 * 3600000;
      const date = new Intl.DateTimeFormat("en-CA", {timeZone: "America/Vancouver"});
      const clock = new Intl.DateTimeFormat("en-GB", {timeZone: "America/Vancouver", hour: "2-digit", minute: "2-digit", hourCycle: "h23"});
      const day = date.format(lastCheckAt) === date.format(fixtureNow) ? "Today" : "Yesterday";
      assert.equal((await availability.locator(".check-detail").textContent()).trim(), `${day} ${clock.format(lastCheckAt)} PT: up`);
      assert.match(await lastCheck.getAttribute("aria-label"), /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} PT: up/);
      assert.match(await graph.locator(".graph-coverage").textContent(), /selected window: (?:Today|Yesterday|[A-Z][a-z]{2} \d{1,2}) \d{2}:\d{2} PT/);
      assert.match(await graph.locator(".graph-coverage").getAttribute("title"), /Selected window: \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} PT/);
    }
    const previousWindowEnd = Date.parse(await graph.getAttribute("data-window-end"));
    detailPublication = true;
    fixtureNow += 60_000;
    await page.clock.setFixedTime(new Date(fixtureNow));
    await page.clock.fastForward(60_001);
    await page.getByText("2 recorded checks in the selected period.", {exact: false}).waitFor();
    await page.getByText("2 recorded samples ·", {exact: false}).waitFor();
    assert.equal(await page.locator(".uptime-history .availability-segment").count(), 2);
    assert.ok(Date.parse(await graph.getAttribute("data-window-end")) > previousWindowEnd);
    assert.ok(Date.parse(await graph.getAttribute("data-window-end")) >= fixtureNow);
    assert.match(await graph.locator(".graph-coverage").textContent(), /coverage: .*PT to .*PT/);
    detailPublication = false;
  }
  // Literal expectations exercise the rendered formatter independently of the oracle above.
  // January uses PST even on runtimes whose timezone data predates Vancouver's 2026 change.
  timeBoundaryFixture = "six-hour";
  for (const [now, expected, wrongDay] of [
    ["2026-01-15T07:59:00Z", "Today 17:59 PT: up", "Yesterday"],
    ["2026-01-15T08:00:00Z", "Yesterday 18:00 PT: up", "Today"],
    ["2026-01-15T14:00:00Z", "Today 00:00 PT: up", "Yesterday"],
  ]) {
    fixtureNow = Date.parse(now);
    await page.clock.setFixedTime(new Date(fixtureNow));
    await page.goto(`${origin}${prefix}/history/${config.sites[0].slug}`);
    await page.reload();
    const availability = page.locator(".uptime-history");
    await availability.locator(".availability-segment").last().waitFor();
    await availability.locator(".availability-segment").last().focus();
    const detail = (await availability.locator(".check-detail").textContent()).trim();
    assert.equal(detail, expected, now);
    assert.doesNotMatch(detail, new RegExp(`^${wrongDay} `), now);
  }
  graphStatusFixture = true;
  timeBoundaryFixture = false;
  fixtureNow = publishedAt;
  await page.clock.setFixedTime(new Date(fixtureNow));
  await page.goto(`${origin}${prefix}/history/${config.sites[0].slug}`);
  await page.reload();
  await page.getByText("4 recorded samples ·", {exact: false}).waitFor();
  const statusGraph = page.locator("section").filter({ hasText: "Recent response times" });
  assert.equal(await statusGraph.getAttribute("data-point-statuses"), "up,degraded,down,unknown");
  assert.equal(await statusGraph.getAttribute("data-point-colors"), "#20bf6b,#f7b731,#eb3b5a,#71717a");
  await page.evaluate(() => { window.chartFillStyles.clear(); window.chartStrokeStyles.clear(); });
  await page.getByRole("button", { name: "Dark theme" }).click();
  await page.waitForFunction(() => document.querySelector('[data-point-colors]')?.dataset.pointColors === "#20bf6b,#f7b731,#eb3b5a,#a1a1aa");
  await page.waitForFunction(() => window.chartFillStyles.has("#a1a1aa"));
  assert.ok(await page.evaluate(() => window.chartStrokeStyles.has("#eb3b5a")));
  await page.evaluate(() => window.chartFillStyles.clear());
  await page.getByRole("button", { name: "Dark theme" }).click();
  await page.waitForFunction(() => document.querySelector('[data-point-colors]')?.dataset.pointColors === "#20bf6b,#f7b731,#eb3b5a,#71717a");
  await page.waitForFunction(() => window.chartFillStyles.has("#71717a"));
  assert.doesNotMatch(await statusGraph.textContent(), /UTC/);
  assert.match(await statusGraph.textContent(), /PT/);

  graphStatusFixture = false;
  await page.goto(`${origin}${prefix}/`);
  for (const [status, lightColor, darkColor] of [
    ["degraded", "rgb(247, 183, 49)", "rgb(247, 183, 49)"],
    ["down", "rgb(235, 59, 90)", "rgb(235, 59, 90)"],
    ["unknown", "rgb(113, 113, 122)", "rgb(161, 161, 170)"],
    ["up", "rgb(32, 191, 107)", "rgb(32, 191, 107)"],
  ]) {
    cardStatusFixture = status;
    await page.reload();
    await page.locator(".live-status article." + status).first().waitFor();
    assert.equal(await page.locator(".live-status article." + status).count(), config.sites.length);
    assert.deepEqual(await page.locator(".live-status .status-badge").allTextContents(), config.sites.map(() => status));
    const cardColors = () => page.locator(".live-status article").evaluateAll((cards) => cards.map((card) => getComputedStyle(card).borderLeftColor));
    assert.deepEqual(await cardColors(), config.sites.map(() => lightColor));
    await page.getByRole("button", { name: "Dark theme" }).click();
    assert.deepEqual(await cardColors(), config.sites.map(() => darkColor));
    await page.getByRole("button", { name: "Dark theme" }).click();
  }
  timeBoundaryFixture = true;
  periodFixture = true;
  fixtureNow = Date.parse("2026-12-08T00:30:00Z");
  await page.clock.setFixedTime(new Date(fixtureNow));
  await page.goto(`${origin}${prefix}/`);
  await page.reload();
  await page.getByText("Monitoring checks completed recently.").waitFor();
  const boundaryLabels = await page.locator(".availability-scale").first().locator("span").allTextContents();
  assert.deepEqual(boundaryLabels, ["Nov 30", "now"]);
  assert.match(await page.locator(".history-coverage").first().textContent(), /^2 checks · Blank time is unmeasured\.$/);
  assert.match(await page.locator(".availability-link .availability-segment").first().getAttribute("title"), /^Yesterday/);
  assert.match(await page.locator(".availability-link").first().getAttribute("aria-label"), /2026-\d{2}-\d{2} \d{2}:\d{2}:\d{2} PT/);
  assert.doesNotMatch(boundaryLabels.join(" "), /UTC/);

  homeLatestLagMs = 5 * 60000;
  await page.reload();
  await page.waitForFunction(() => document.querySelector(".availability-scale span:last-child")?.textContent === "5m ago");
  assert.match(await page.locator(".availability-scale span:last-child").first().getAttribute("title"), /^Latest check: 2026-/);
  fixtureNow += 60000;
  homeLatestLagMs = 6 * 60000;
  await page.clock.setFixedTime(new Date(fixtureNow));
  await page.clock.fastForward(60001);
  await page.waitForFunction(() => document.querySelector(".availability-scale span:last-child")?.textContent === "6m ago");
  homeLatestLagMs = 0;
  fixtureNow = Date.parse("2026-12-08T00:30:00Z");
  await page.clock.setFixedTime(new Date(fixtureNow));
  const context2 = await browser.newContext({ serviceWorkers: "block", timezoneId: "Asia/Tokyo" });
  // Routes are context-local: this second clock must not call live GitHub during CI.
  await context2.route("https://api.github.com/**", (route) => route.fulfill({json: []}));
  await context2.route("https://raw.githubusercontent.com/**", (route) => route.abort());
  await context2.route(`${publicSite}/**`, async (route) => {
    const target = new URL(route.request().url());
    if (target.pathname.endsWith("/status-snapshot.json")) {
      const base = JSON.parse(await readFile(join(dir, "status-snapshot.json"), "utf8"));
      const checkedAt = new Date(fixtureNow).toISOString();
      const times = [new Date(fixtureNow - 1.25 * 86400000).toISOString(), new Date(fixtureNow).toISOString()];
      const datedResponseTimes = Object.fromEntries(config.sites.map(({slug}) => [slug, times.map((point, index) => ({checkedAt: point, ms: 125 + index}))]));
      const availability = Object.fromEntries(config.sites.map(({slug}) => [slug, times.map((point) => ({checkedAt: point, status: "up"}))]));
      const availabilityHistoryText = JSON.stringify(availability);
      const manifest = {...base.manifest,
        availabilityHistorySha256: createHash("sha256").update(availabilityHistoryText).digest("hex"),
        datedResponseTimesSha256: createHash("sha256").update(JSON.stringify(datedResponseTimes)).digest("hex"),
        datedAvailabilitySha256: createHash("sha256").update(JSON.stringify(availability)).digest("hex")};
      const heartbeat = {...base.heartbeat, checkedAt,
        availabilityHistorySha256: manifest.availabilityHistorySha256,
        sites: base.heartbeat.sites.map((site) => ({...site, checkedAt}))};
      await route.fulfill({json: {...base, heartbeat, manifest, datedResponseTimes, datedAvailability: availability, availabilityHistoryText}});
      return;
    }
    const response = await fetch(`${origin}${target.pathname}${target.search}`);
    await route.fulfill({ status: response.status, contentType: response.headers.get("content-type"), body: Buffer.from(await response.arrayBuffer()) });
  });
  const page2 = await context2.newPage();
  page2.on("pageerror", (error) => errors.push(error.message));
  await page2.clock.install({ time: new Date(fixtureNow) });
  await page2.goto(`${origin}${prefix}/`);
  await page2.getByText("Monitoring checks completed recently.").waitFor();
  const boundaryLabels2 = await page2.locator(".availability-scale").first().locator("span").allTextContents();
  assert.deepEqual(boundaryLabels2, boundaryLabels);
  for (const [now, expected] of [
    ["2026-12-08T06:30:00Z", ["Nov 30", "now"]],
    ["2026-12-08T07:30:00Z", ["Dec 1", "now"]],
  ]) {
    fixtureNow = Date.parse(now);
    for (const tab of [page, page2]) {
      await tab.clock.setFixedTime(new Date(fixtureNow));
      await tab.reload();
      await tab.getByText("Monitoring checks completed recently.").waitFor();
      assert.deepEqual(await tab.locator(".availability-scale").first().locator("span").allTextContents(), expected);
    }
  }
  fixtureNow = Date.parse("2026-12-08T00:30:00Z");
  await page.clock.setFixedTime(new Date(fixtureNow));
  await page.goto(`${origin}${prefix}/history/${config.sites[0].slug}`);
  const colourHistory = page.locator(".uptime-history");
  await colourHistory.locator(".availability-segment").first().waitFor();
  await page.getByRole("combobox", {name: /^Statistics period/}).selectOption("Week");
  await page.waitForFunction(() => document.querySelector(".uptime-history .check-detail")?.textContent.includes("Yesterday"));
  const compactCoverage = await colourHistory.locator(".check-detail").textContent();
  assert.match(compactCoverage, /Yesterday/);
  assert.doesNotMatch(compactCoverage, /2026-\d{2}-\d{2}/);
  const firstColourCheck = colourHistory.locator(".availability-segment").first();
  assert.match(await firstColourCheck.getAttribute("aria-label"), /2026-\d{2}-\d{2} \d{2}:\d{2}:\d{2} PT/);
  assert.match(await firstColourCheck.getAttribute("title"), /^Yesterday/);
  await firstColourCheck.focus();
  assert.match(await colourHistory.locator(".check-detail").textContent(), /^Yesterday/);
  const compactGraphCoverage = page.locator(".graph-coverage").first();
  assert.match(await compactGraphCoverage.textContent(), /Yesterday/);
  assert.doesNotMatch(await compactGraphCoverage.textContent(), /2026-\d{2}-\d{2}/);
  assert.match(await compactGraphCoverage.getAttribute("title"), /2026-\d{2}-\d{2}/);
  await page.setViewportSize({width:390,height:844});
  await page.waitForTimeout(300);
  const mobileLabels = await page.locator(".uptime-history .check-detail, .graph-coverage").evaluateAll((labels) => labels.map((label) => ({width:label.clientWidth, scrollWidth:label.scrollWidth, right:label.getBoundingClientRect().right})));
  assert.ok(mobileLabels.length >= 2);
  assert.ok(mobileLabels.every((label) => label.scrollWidth <= label.width + 1 && label.right <= 391), JSON.stringify(mobileLabels));
  await mkdir(resolve(".local-work/yesterday-labels"), {recursive:true});
  await page.screenshot({path: resolve(".local-work/yesterday-labels/mobile.png"),fullPage:true});
  await page.setViewportSize({width:1280,height:900});
  await page.screenshot({path: resolve(".local-work/yesterday-labels/desktop.png"),fullPage:true});
  await context2.close();
  assert.deepEqual(errors, []);
  console.log("Browser checks passed: healthy/stale data, escaped incident comments, credential-free rate limits, desktop and mobile.");
} catch (error) {
  const pages = await Promise.all(browser.contexts().flatMap((context) => context.pages()).map(async (tab) => ({
    url: tab.url(),
    now: await tab.evaluate(() => new Date(Date.now()).toISOString()).catch(() => null),
    body: await tab.locator("body").innerText().then((text) => text.slice(0, 3500)).catch(() => ""),
  })));
  console.error(JSON.stringify({ errors, fixtureNow: new Date(fixtureNow).toISOString(), fresh, pages }));
  throw error;
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}

await import("./test-error-history.mjs");
