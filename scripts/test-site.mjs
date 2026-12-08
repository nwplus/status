import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
let detailPublication = false;
const artifactLatency = JSON.parse(await readFile(join(dir, "dated-response-times.json"), "utf8"));
let historyFixture = "valid";
let commitsRequests = 0;
const publishedAt = Date.parse(monitoringRecord.checkedAt);
let fixtureNow = publishedAt;
const hostileComment = '<img src=x onerror="window.statusPageXss=true">[click](javascript:alert(1))';
let page;
try {
  // Browser routing cannot intercept service-worker fetches to the mocked Pages host.
  const context = await browser.newContext({ serviceWorkers: "block" });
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
      const allSummary = config.sites.map((site) => ({ ...site, icon: `${origin}${prefix}/nwplus-logo.svg`, status: "up", uptime: "100%", uptimeDay: "100%", uptimeWeek: "98%", uptimeMonth: "97%", time: 120, timeDay: 120, timeWeek: 145, timeMonth: 180 }));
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
      const periodDays = detailPublication ? [0.25, 0] : [400, 45, 12, 3, 0.25];
      const periodBase = detailPublication ? fixtureNow : publishedAt;
      const times = periodDays.map((days) => new Date(periodBase - days * 86400000).toISOString());
      const chartRows = (make) => Object.fromEntries(config.sites.map(({slug}) => [slug, times.map(make)]));
      const datedResponseTimes = periodFixture ? chartRows((checkedAt, index) => ({checkedAt, ms: 125 + (detailPublication ? index * 40 : 0)})) : artifactLatency;
      const availability = periodFixture ? chartRows((checkedAt) => ({checkedAt, status: "up"})) : statusHistory;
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
    const draw = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function(text, ...args) {
      if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/.test(text)) window.chartTickLabels.add(text);
      return draw.call(this, text, ...args);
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
      body = [{ id: 123, body: hostileComment, created_at: "2026-12-01T00:00:00Z", user: { login: 'test-user', html_url: 'javascript:alert(1)' }, html_url: 'javascript:alert(1)' }];
    } else if (url.pathname.endsWith("/issues/1")) {
      body = { number: 1, title: "Test incident", state: "closed", body: "", created_at: "2026-12-01T00:00:00Z", closed_at: "2026-12-01T00:10:00Z" };
    }
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
  });
  await context.route("https://raw.githubusercontent.com/**", (route) => route.abort());
  await page.goto(`${origin}${prefix}/`);
  await page.waitForLoadState("networkidle");
  await page.getByText("Monitoring checks completed recently.").waitFor();
  await page.locator(".availability-bar").first().waitFor();
  assert.match(await page.locator("body").evaluate((element) => getComputedStyle(element).fontFamily), /sans-serif/);
  assert.equal(await page.locator(".live-status article.up").count(), 2);
  assert.equal(await page.locator(".history-link").count(), 2);
  assert.equal(await page.locator(".availability-bar").count(), 2);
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
  assert.match(await page.locator(".availability-link").first().getAttribute("aria-label"), /UTC/);
  assert.equal(await page.locator(".sparkline").count(), 0);
  assert.equal(await page.locator(".status-badge").first().evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(22, 101, 52)");
  assert.equal(await page.locator(".availability-segment.up").first().evaluate((element) => getComputedStyle(element).backgroundColor), "rgb(21, 128, 61)");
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
  await page.getByRole("heading", { name: "Recent response times (UTC)" }).waitFor();
  assert.match(await page.getByText(/recorded samples/).textContent(), /\d{4}-\d{2}-\d{2} \d{2}:\d{2}.*UTC/);
  const period = page.getByLabel("Statistics period");
  const stats = page.locator("label").filter({ has: period }).locator("xpath=following-sibling::dl[1]").locator("dd");
  for (const [window, uptime, latency] of [["Day", "100%", "120ms"], ["Week", "98%", "145ms"], ["Month", "97%", "180ms"], ["Year", "Unknown", "Unknown"]]) {
    await period.selectOption(window);
    assert.equal((await stats.nth(0).textContent()).trim(), uptime);
    assert.equal((await stats.nth(1).textContent()).trim().replace(/\s+/g, ""), latency);
  }
  fresh = false;
  await page.clock.fastForward(21 * 60_000);
  fixtureNow += 21 * 60_000;
  await page.locator(".tag.unknown").waitFor();
  assert.equal(await page.locator(".tag.unknown").count(), 1);
  assert.equal(await page.locator(".uptime-history .availability-segment").count(), statusHistory[config.sites[0].slug].length);
  fresh = true;
  fixtureNow += 60_000;
  await page.clock.fastForward(60_000);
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
  await page.clock.fastForward(60_000);
  await page.getByText("Monitoring checks completed recently.").waitFor();
  await page.locator(".availability-bar").first().waitFor();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Horizontal overflow at ${width}px`);
    await page.screenshot({ path: `.build/status-${width}.png`, fullPage: true });
  }
  fresh = false;
  await page.clock.fastForward(21 * 60_000);
  await page.getByText(/Monitoring updates are delayed/).waitFor();
  assert.equal(await page.locator(".live-status article.up").count(), 0);
  assert.deepEqual(await page.locator(".live-status .status-badge").allTextContents(), config.sites.map(() => "unknown"));
  assert.equal(await page.locator(".live-status article.unknown").count(), 2);
  assert.equal(await page.locator(".availability-bar").count(), 2);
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
  await page.getByRole("heading", { name: "Status temporarily unavailable" }).waitFor();
  assert.equal(await page.locator("input").count(), 0);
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
  for (const {slug} of config.sites) {
    fixtureNow = publishedAt;
    await page.clock.setFixedTime(new Date(fixtureNow));
    await page.goto(`${origin}${prefix}/history/${slug}`);
    await page.evaluate(() => window.chartTickLabels.clear());
    await page.waitForFunction(() => window.chartTickLabels.size >= 2);
    const graph = page.locator("section").filter({ hasText: "Recent response times (UTC)" });
    for (const [window, days, count] of [["Day", 1, 1], ["Week", 7, 2], ["Month", 30, 3], ["Year", 365, 4], ["Day", 1, 1]]) {
      await page.getByLabel("Statistics period").selectOption(window);
      await page.getByText(`${count} recorded checks in the selected period.`, {exact: false}).waitFor();
      await page.getByText(`${count} recorded samples ·`, {exact: false}).waitFor();
      assert.equal(await page.locator(".uptime-history .availability-segment").count(), count);
      assert.match(await page.locator(".uptime-history .availability-segment").first().getAttribute("title"), /UTC: up$/);
      assert.ok((await page.locator(".uptime-history .availability-scale span").allTextContents()).every((label) => label.endsWith(" UTC")));
      const start = Date.parse(await graph.getAttribute("data-window-start"));
      const end = Date.parse(await graph.getAttribute("data-window-end"));
      assert.equal(end - start, days * 86400000);
      const availability = page.locator(".uptime-history");
      assert.equal(Date.parse(await availability.getAttribute("data-window-end")) - Date.parse(await availability.getAttribute("data-window-start")), days * 86400000);
      const lastCheck = availability.locator(".availability-segment").last();
      assert.ok(parseFloat(await lastCheck.evaluate((element) => element.style.left)) > 70);
      await lastCheck.focus();
      assert.match(await availability.locator(".check-detail").textContent(), /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC: up/);
      assert.match(await graph.locator(".graph-coverage").textContent(), /selected window: \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/);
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
    assert.match(await graph.locator(".graph-coverage").textContent(), /coverage: .*UTC to .*UTC/);
    detailPublication = false;
  }
  assert.deepEqual(errors, []);
  console.log("Browser checks passed: healthy/stale data, escaped incident comments, credential-free rate limits, desktop and mobile.");
} catch (error) {
  console.error(JSON.stringify({ errors, url: page?.url(), body: await page?.locator("body").innerText().catch(() => "") }));
  throw error;
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
