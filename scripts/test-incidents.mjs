import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { resolve, join, extname, sep } from "node:path";
const require = createRequire(resolve(".build/status-page/package.json")), {chromium} = require("playwright");
const dir = resolve(".build/status-page/__sapper__/export"), out = resolve(process.env.STATUS_EVIDENCE_DIR || ".local-work/incident-automation");
await mkdir(out, {recursive: true});
const config = JSON.parse(await readFile(".upptimerc.yml", "utf8")), snapshot = await readFile(join(dir, "status-snapshot.json"), "utf8");
const mime = {".html":"text/html", ".js":"text/javascript", ".css":"text/css", ".json":"application/json", ".svg":"image/svg+xml", ".png":"image/png"};
const server = createServer(async (req, res) => {
  try {
    let path = resolve(dir, "." + decodeURIComponent(new URL(req.url, "http://localhost").pathname));
    if (path === dir) path = join(dir, "index.html");
    if (!path.startsWith(dir + sep)) {res.writeHead(404).end(); return;}
    let bytes; try {bytes = await readFile(path);} catch {path = join(dir, "404.html"); bytes = await readFile(path);}
    res.writeHead(200, {"content-type": mime[extname(path)] || "application/octet-stream"}).end(bytes);
  } catch {res.writeHead(500).end();}
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`, browser = await chromium.launch({channel: "chrome", headless: true});
const at = "2026-12-08T12:00:00.000Z", iso = (minute) => new Date(Date.parse(at) + minute * 60000).toISOString();
const hostile = '<img src=x onerror="window.incidentXss=1">[unsafe](javascript:alert(1))';
const bot = {id: 41898282, login: "github-actions[bot]", type: "Bot"};
const originalBody = "Status: Investigating\n\nOriginal automated public report, unchanged during comment-only updates.";
const issue = () => ({number: 1, title: "Portal: investigating service disruption " + "long-operation-name".repeat(8), body: originalBody, state: "open", user: bot,
  author_association: "NONE", labels: [{name: "status"}, {name: "incident-automation"}, {name: config.sites[1].slug}], created_at: at, updated_at: at, closed_at: null, comments: 0});
const results = [];
try {
  for (const width of [1280, 390]) for (const theme of ["light", "dark"]) {
    let current = issue(), comments = [], fail = false, notModified = false, requests = 0, conditional = 0, listReads = 0, commentReads = 0;
    const context = await browser.newContext({viewport: {width, height: 900}, serviceWorkers: "block"});
    await context.addInitScript((theme) => {localStorage.setItem("nwplus-theme", theme);}, theme);
    await context.route("https://api.github.com/**", async (route) => {
      const u = new URL(route.request().url()); requests++;
      if (route.request().headers()["if-none-match"]) conditional++;
      if (fail) {await route.fulfill({status: 503, body: "unavailable"}); return;}
      if (notModified && route.request().headers()["if-none-match"]) {await route.fulfill({status: 304}); return;}
      const isComments = u.pathname.endsWith("/comments"), isDetail = u.pathname.endsWith("/issues/1");
      if (isComments) commentReads++; else if (!isDetail) listReads++;
      await route.fulfill({json: isComments ? comments : isDetail ? current : [current], headers: {
        etag: '"incident-' + current.updated_at + '"', "access-control-expose-headers": "etag, link, x-ratelimit-reset, retry-after"}});
    });
    await context.route("https://raw.githubusercontent.com/**", (route) => route.abort());
    await context.route("https://status.nwplus.io/**", async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname.endsWith("status-snapshot.json")) {await route.fulfill({contentType: "application/json", body: snapshot}); return;}
      const r = await fetch(origin + u.pathname);
      await route.fulfill({status: r.status, contentType: r.headers.get("content-type"), body: Buffer.from(await r.arrayBuffer())});
    });
    const home = await context.newPage(), detail = await context.newPage(), errors = [];
    for (const page of [home, detail]) page.on("pageerror", (e) => errors.push(e.message));
    await home.clock.install({time: new Date(at)}); // Playwright clock is shared by this browser context.
    await home.goto(origin); await home.locator('[data-incidents-state="ready"]').first().waitFor();
    assert.equal(requests, 1, "all Home sections share one list read before any comments exist");
    await detail.goto(origin + "/incident/1"); await detail.locator('[data-incident-state="ready"]').waitFor();
    const homePhase = (phase) => home.locator(`[data-incident-number="1"] [data-incident-phase="${phase}"]`);
    const detailPhase = (phase) => detail.locator(`h2 [data-incident-phase="${phase}"]`);
    await homePhase("Investigating").waitFor(); await detailPhase("Investigating").waitFor();
    const incidentLink = home.getByRole("link", {name: "Incident #1"}).first();
    await incidentLink.focus(); assert.equal(await incidentLink.evaluate((el) => el === document.activeElement), true);
    await detail.getByText("@github-actions[bot] · Automation update", {exact: true}).waitFor();
    const pages = [home, detail];
    async function tick(minute, phase) {
      const homeResponse = home.waitForResponse((r) => r.url().includes("api.github.com") && r.status() === 200);
      const detailResponse = detail.waitForResponse((r) => r.url().includes("api.github.com") && r.status() === 200);
      await home.clock.setFixedTime(new Date(iso(minute))); await home.clock.fastForward(300000);
      await homeResponse; await detailResponse;
      for (const page of pages) await page.locator(`time[datetime="${current.updated_at}"]`).first().waitFor();
      await homePhase(phase).waitFor(); await detailPhase(phase).waitFor();
    }
    const update = (body, minute, patch = {}) => ({id: 12, body, user: {id: 7, login: "maintainer", type: "User"}, author_association: "MEMBER", created_at: iso(5), updated_at: iso(minute), ...patch});
    // ONLY comments and GitHub's issue activity clock change; the automated body stays untouched.
    current = {...current, comments: 1, updated_at: iso(5)}; comments = [update("Status: Identified\n\nInvestigating the affected operation.", 5)];
    await tick(5, "Identified");
    current = {...current, updated_at: iso(10)}; comments[0] = update("Status: Monitoring\n\nRecovery is being verified.", 10);
    await tick(10, "Monitoring");
    assert.equal(current.body, originalBody);
    // Same-time outsider directive cannot advance phase and remains attributed discussion.
    current = {...current, comments: 2, updated_at: iso(15)};
    comments.push(update("Status: Investigating\n\n" + hostile, 15, {id: 13, user: {id: 9, login: "outsider", type: "User"}, author_association: "NONE", created_at: iso(15)}));
    await tick(15, "Monitoring");
    await detail.getByText("@outsider · Discussion", {exact: true}).waitFor();
    await detail.getByText("@maintainer · Maintainer update", {exact: true}).waitFor();
    assert.equal(await detail.locator('article img, article a[href^="javascript:"]').count(), 0);
    assert.equal(await detail.evaluate(() => window.incidentXss), undefined);
    assert.equal(current.body, originalBody, "outsider test must not change the issue body to mask precedence");
    for (const page of pages) assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await home.screenshot({path: join(out, `incidents-home-${width}-${theme}.png`), fullPage: true, timeout: 12000});
    await detail.screenshot({path: join(out, `incidents-detail-${width}-${theme}.png`), fullPage: true, timeout: 12000});
    // A later legitimate edit to that original trusted comment changes both views without a reload.
    current = {...current, updated_at: iso(20)}; comments[0] = update("Status: Identified\n\nRechecking a separate operation.", 20);
    await tick(20, "Identified");
    current = {...current, updated_at: iso(25)}; comments[0] = update("Status: Monitoring\n\nFinal recovery verification.", 25);
    await tick(25, "Monitoring");
    current = {...current, title: "Portal restored", state: "closed", closed_at: iso(30), updated_at: iso(30)};
    await tick(30, "Resolved");
    await home.getByRole("heading", {name: "Past incidents", exact: true}).waitFor();
    await home.getByText("No open incidents. Availability is reported separately below.", {exact: true}).waitFor();
    assert.equal(current.body, originalBody, "closure/history also retains the original automated body");
    notModified = true;
    const home304 = home.waitForResponse((r) => r.url().includes("api.github.com") && r.status() === 304);
    const detail304 = detail.waitForResponse((r) => r.url().includes("api.github.com") && r.status() === 304);
    await home.clock.fastForward(300000); await home304; await detail304;
    assert.ok(conditional >= 2);
    fail = true; notModified = false;
    await home.clock.fastForward(300000);
    await home.locator('[data-incidents-state="unavailable"]').first().waitFor();
    await detail.locator('[data-incident-state="unavailable"]').waitFor();
    await homePhase("Resolved").waitFor(); await detailPhase("Resolved").waitFor();
    assert.equal(await home.getByText("Incident updates unavailable.", {exact: false}).count(), 1);
    fail = false;
    await home.getByRole("link", {name: "Incident #1"}).first().focus(); await home.keyboard.press("Enter");
    await home.locator('h2 [data-incident-phase="Resolved"]').waitFor();
    assert.deepEqual(errors, []);
    results.push({width, theme, requests, conditional, listReads, commentReads, commentOnlyBodyUnchanged: true, phases: ["Investigating", "Identified", "Monitoring", "Monitoring (outsider ignored)", "Identified", "Monitoring", "Resolved"], errors});
    await context.close();
  }
  await writeFile(join(out, "incident-browser-results.json"), JSON.stringify(results, null, 2));
  console.log("Incident mounted checks passed: no-reload Home/detail trusted comment-only phases and ties with untouched body; outsider ignored/attributed; closure/history; shared reads, 304, failed-fetch retention, wrapping, safe text; desktop/mobile and both themes.");
} finally {await browser.close(); await new Promise((r) => server.close(r));}
