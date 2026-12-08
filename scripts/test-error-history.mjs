import {installChartDrawAudit,readChartDrawAudit,assertChartDrawContrast,assertChartTooltipContrast} from "./chart-contrast-browser.mjs";
import assert from "node:assert/strict";
import {readFile, writeFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {createServer} from "node:http";
import {createHash} from "node:crypto";
import {resolve,join,extname,sep} from "node:path";
import {buildErrorHistory,projectErrorSample} from "./error-history.mjs";
const require=createRequire(resolve(".build/status-page/package.json"));
const {chromium}=require("playwright");
const dir=resolve(".build/status-page/__sapper__/export");
const config=JSON.parse(await readFile(".upptimerc.yml","utf8"));
const raw=JSON.parse(await readFile("scripts/fixtures/error-snapshot-v1.json","utf8"));
const prefix=config["status-website"].baseUrl || "";
const publicSite=config["status-website"].cname ? "https://"+config["status-website"].cname+prefix : "https://"+config.owner+".github.io/"+config.repo+prefix;
const hash=(text)=>createHash("sha256").update(text).digest("hex");
const initial=Date.parse(raw.checkedAt);
let now=initial, mode="ready", polls=0, releaseRead=null;
const iso=(n)=>new Date(n).toISOString();
function snapshot() {
  const summaryText=JSON.stringify(config.sites.map((s)=>({...s,status:"up",code:200,responseTime:120,uptimeDay:"100%",uptimeWeek:"100%",timeDay:120,timeWeek:130,lastUpdated:iso(now)})));
  const availabilityHistoryText=JSON.stringify(Object.fromEntries(config.sites.map((s)=>[s.slug,[{checkedAt:iso(now),status:"up"}]])));
  const responseHistoryText=JSON.stringify(Object.fromEntries(config.sites.map((s)=>[s.slug,[120]])));
  const heartbeat={publisher:"grafana-cloud-status-publisher/v1",publisherVersion:1,publisherWindowKey:Math.floor(now/300000),checkedAt:iso(now),summarySha256:hash(summaryText),availabilityHistorySha256:hash(availabilityHistoryText),responseHistorySha256:hash(responseHistoryText),sites:config.sites.map((s)=>({...s,...config.monitoring.sites.find((x)=>x.slug===s.slug),status:"up",checkedAt:iso(now)}))};
  const {checkedAt,sites,...manifest}=heartbeat;
  let errorHistory=buildErrorHistory(null,null,now,["hacker-portal"]);
  if(!["empty","target-transition-empty"].includes(mode)) {
    errorHistory=null;
    for(const [i,offset] of [2400000,2100000,1800000,900000,600000,300000,0].entries()) {
      const p=projectErrorSample(raw), t=now-offset;
      p.checkedAt=iso(t); p.window.startedAt=iso(t-900000); p.server.lastObservedAt=iso(t); p.reported.startedAt=iso(now-3000000); p.reported.lastReceivedAt=iso(t);
      p.server.error5xxCount=i===3?30:0; p.server.client4xxCount=15; p.server.throttle429Count=i===3?10:0; p.reported.eventCount=2;
      if(mode==="browser-spike") {p.reported.eventCount=15000;p.reported.batchCount=300;}
      if(mode==="no-traffic") Object.assign(p.server,{requestCount:0,error5xxCount:0,throttle429Count:0,client4xxCount:0,lastObservedAt:null});
      if(mode==="browser-reset" && offset===0) {p.reported.startedAt=iso(t);p.reported.eventCount=0;p.reported.batchCount=0;p.reported.bytes=0;p.reported.lastReceivedAt=null;}
      if(mode==="restart" && offset===0) {p.window.startedAt=iso(t-1000);p.window.complete=false;}
      errorHistory=buildErrorHistory(errorHistory,p,t,["hacker-portal"]);
    }
  }
  if(mode.startsWith("target-transition")) {
    errorHistory.targetTransition={checkedAt:iso(mode==="target-transition-empty"?now:now-2400000),previousSiteSlugs:["hackathon-website"],previousSampleCheckedAt:iso(now-2700000)};
    if(mode==="target-transition-empty") errorHistory.state="unavailable";
  }
  if(mode==="unavailable") {
    errorHistory.samples=errorHistory.samples.slice(0,-1);
    errorHistory.checkedAt=errorHistory.samples.at(-1).checkedAt;
    heartbeat.errorHistoryCollectionState=manifest.errorHistoryCollectionState="unavailable";
  }
  if(mode==="duplicate") errorHistory.samples.push(errorHistory.samples.at(-1));
  if(mode==="future") errorHistory.samples.at(-1).checkedAt=iso(now+1);
  if(mode==="malformed") errorHistory.samples.at(-1).server.requestCount=-1;
  if(mode!=="not-configured") heartbeat.errorHistorySha256=manifest.errorHistorySha256=mode==="digest"?"0".repeat(64):hash(JSON.stringify(errorHistory));
  if(mode==="missing") errorHistory=null;
  if(mode==="not-configured") errorHistory=null;
  return {summaryText,heartbeat,manifest,availabilityHistoryText,responseHistoryText,errorHistory};
}
const types={".html":"text/html",".js":"text/javascript",".json":"application/json",".svg":"image/svg+xml",".css":"text/css",".png":"image/png"};
const server=createServer(async(req,res)=>{
  try{const url=new URL(req.url,"http://localhost"), relative=url.pathname.slice(prefix.length+1)||"index.html";
    let file=resolve(dir,relative);if(!file.startsWith(dir+sep)){res.writeHead(404).end();return;}
    let data;try{data=await readFile(file);}catch{file=join(dir,"404.html");data=await readFile(file);}
    res.writeHead(200,{"content-type":types[extname(file)]||"application/octet-stream"}).end(data);
  }catch{res.writeHead(500).end();}
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const origin="http://127.0.0.1:"+server.address().port;
const browser=await chromium.launch({headless:true,channel:"chrome"});
const errors=[],report=[],contrastReport=[];
const contrastRun=Date.now();
try {
  for(const viewport of [{width:1280,height:1100},{width:390,height:844}]) {
    const context=await browser.newContext({serviceWorkers:"block",viewport,timezoneId:"Asia/Tokyo"});
    // Fixtures are installed independently in every browser context.
    await context.route("**/*",async route=>{
      const u=new URL(route.request().url());
      if(u.href.startsWith(publicSite+"/") && u.pathname.endsWith("/status-snapshot.json")){polls++; if(mode==="loading") await new Promise(r=>releaseRead=r); await route.fulfill({json:snapshot()});return;}
      if(u.hostname==="api.github.com"){await route.fulfill({json:[]});return;}
      if(u.origin===origin){await route.continue();return;}
      if(u.href.startsWith(publicSite+"/")){const r=await fetch(origin+u.pathname);await route.fulfill({status:r.status,contentType:r.headers.get("content-type"),body:Buffer.from(await r.arrayBuffer())});return;}
      await route.abort();
    });
    await installChartDrawAudit(context);
    const page=await context.newPage(); page.on("pageerror",e=>errors.push(e.message));
    await page.clock.install({time:new Date(initial)});
    now=initial;mode="ready";
    const open=async()=>{await page.goto(origin+prefix+"/history/hacker-portal");await page.locator('[data-error-state="'+(["duplicate","future","malformed","missing","digest"].includes(mode)?"invalid-history":mode==="target-transition-empty"?"unavailable":mode==="target-transition"?"ready":mode==='browser-spike'||mode==='browser-reset'||mode==='no-traffic'||mode==='restart'||mode==='empty'?"ready":mode)+'"]').waitFor();};
    mode="loading";
    await page.goto(origin+prefix+"/history/hacker-portal");
    await page.locator('[data-error-state="loading"]').waitFor();
    assert.match(await page.locator(".error-history").textContent(),/Loading application error history/);
    mode="ready"; releaseRead();
    await page.locator('[data-error-state="ready"]').waitFor();
    for(const theme of ["light","dark"]) {
      mode="ready";await open();
      if(theme==="dark") await page.getByRole("button",{name:"Dark theme"}).click();
      const panel=page.locator(".error-history"); await panel.scrollIntoViewIfNeeded();
      assert.equal(await panel.getAttribute("data-error-samples"),"7");assert.equal(await panel.getAttribute("data-error-gaps"),"1");assert.equal(await panel.getAttribute("data-browser-gaps"),"1");
      assert.equal(await panel.locator("canvas").count(),2);
      await panel.getByLabel("Error history period").selectOption("Week");
      assert.equal(Date.parse(await panel.getAttribute("data-window-end"))-Date.parse(await panel.getAttribute("data-window-start")),7*86400000);
      await panel.getByLabel("Error history period").selectOption("Day");
      await panel.locator("summary").focus();await page.keyboard.press("Enter");
      await panel.locator(".sample-time").first().focus();assert.match(await page.evaluate(()=>document.activeElement.textContent),/2026-12-08.*PT/);await page.keyboard.press("Enter");assert.match(await panel.locator(".sample-detail").textContent(),/Server window starts.*last request.*Browser reporting interval starts/);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      await panel.locator("summary").click();
      const draws=await assertChartDrawContrast(page,assert,theme);
      contrastReport.push({width:viewport.width,theme,kind:"initial",draws});
      contrastReport.push({width:viewport.width,theme,kind:"tooltip",draws:await assertChartTooltipContrast(page,assert,theme)});
      await panel.screenshot({path:".local-work/error-history/contrast-"+contrastRun+"-"+theme+"-"+viewport.width+".png"});
      report.push({theme,width:viewport.width,mode:"ready",snapshots:7,canvases:2,gaps:1});
    }
    const beforeSwitch=await page.locator(".error-history").evaluate(node=>({start:node.dataset.windowStart,end:node.dataset.windowEnd,samples:node.dataset.errorSamples,gaps:node.dataset.errorGaps,browserGaps:node.dataset.browserGaps}));
    const beforeUrl=page.url();
    // Change theme on this already mounted detail page, without navigation/reload.
    for(const appearance of ["light","dark"]) {
      await page.getByRole("button",{name:"Dark theme"}).click();
      contrastReport.push({width:viewport.width,theme:appearance,kind:"live-switch",draws:await assertChartDrawContrast(page,assert,appearance)});
      contrastReport.push({width:viewport.width,theme:appearance,kind:"live-switch-tooltip",draws:await assertChartTooltipContrast(page,assert,appearance)});
      assert.equal(page.url(),beforeUrl);
      assert.deepEqual(await page.locator(".error-history").evaluate(node=>({start:node.dataset.windowStart,end:node.dataset.windowEnd,samples:node.dataset.errorSamples,gaps:node.dataset.errorGaps,browserGaps:node.dataset.browserGaps})),beforeSwitch);
    }
    for(mode of ["no-traffic","empty","restart","unavailable","not-configured","duplicate","future","malformed","missing","digest","browser-spike","browser-reset","target-transition","target-transition-empty"]) {
      await open();const panel=page.locator(".error-history");
      if(mode==="no-traffic") assert.match(await panel.textContent(),/No traffic/);
      if(mode==="empty") assert.match(await panel.textContent(),/Coverage is unknown/);
      if(mode==="restart") {assert.match(await panel.textContent(),/warming up after start or restart/);assert.equal(await panel.getAttribute("data-error-gaps"),"2");}
      if(["duplicate","future","malformed","missing","digest"].includes(mode)) assert.equal(await panel.locator("canvas").count(),0);
      if(mode==="browser-spike") assert.match(await panel.textContent(),/15000 events/);
      if(mode==="browser-reset") {
        assert.equal(await panel.getAttribute("data-error-gaps"),"1");
        assert.equal(await panel.getAttribute("data-browser-gaps"),"2");
        assert.match(await panel.textContent(),/resettable interval of up to one hour/);
        await panel.locator("summary").click();
        await panel.locator(".sample-time").first().focus();await page.keyboard.press("Enter");
        assert.match(await panel.locator(".sample-detail").textContent(),/Browser counters reset since the previous recorded snapshot; this is not evidence of recovery/);
        assert.match(await panel.locator("tbody tr").first().textContent(),/Interval reset/);
      }
      if(mode==="restart") assert.equal(await panel.getAttribute("data-browser-gaps"),"1");
      if(mode==="unavailable") {assert.equal(await panel.getAttribute("data-error-samples"),"6");assert.match(await panel.textContent(),/latest application snapshot is unavailable/);}
      if(mode.startsWith("target-transition")) {
        const boundary=panel.locator(".scope-transition");await boundary.locator("summary").focus();await page.keyboard.press("Enter");
        assert.match(await boundary.textContent(),/New target-scoped timeline/);
        assert.match(await boundary.textContent(),/hackathon-website to hacker-portal/);
        assert.match(await boundary.textContent(),/Earlier samples were not reassigned or backfilled/);
        assert.match(await boundary.textContent(),/Older public snapshots remain in Git history/);
        assert.ok(await boundary.getAttribute("data-target-transition-at"));
        assert.equal(await panel.getAttribute("data-error-samples"),mode==="target-transition-empty"?"0":"7");
        for (const appearance of ["light","dark"]) {
          if(await page.evaluate(()=>document.documentElement.getAttribute("data-theme"))!==appearance) await page.getByRole("button",{name:"Dark theme"}).click();
          assert.equal(await page.evaluate(()=>document.documentElement.getAttribute("data-theme")),appearance);
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
          await panel.screenshot({path:".local-work/error-history/"+mode+"-"+appearance+"-"+viewport.width+".png"});
        }
      }
      assert.equal(await page.locator(".tag.up").count(),1,"optional history must not change probe status: "+mode);
      report.push({width:viewport.width,mode});
    }
    // Keep one mounted page while the publication changes and the minute poll refreshes it.
    mode="ready";await open();const before=polls;
    now+=300000;await page.clock.setFixedTime(new Date(now));await page.clock.fastForward(60000);
    await page.waitForFunction(t=>document.querySelector(".error-history")?.getAttribute("data-window-end")===new Date(t).toISOString(),now);
    assert.ok(polls>before);assert.match(await page.locator(".error-history .coverage").textContent(),new RegExp("15:05|08:05|PT"));
    // Staleness is evaluated against the browser clock, not a freshly relabelled sample.
    await page.clock.setFixedTime(new Date(now+1200001));await page.clock.fastForward(60000);
    await page.locator('[data-error-state="stale"]').waitFor();
    await context.close();
  }
  assert.deepEqual(errors,[]);
  await writeFile(".local-work/error-history/contrast-"+contrastRun+"-report.json",JSON.stringify({contrastRun,contrastReport},null,2));
  await writeFile(".local-work/error-history/browser-report.json",JSON.stringify({report,errors,polls},null,2));
  console.log("Error-history browser checks passed: desktop/mobile, both themes, ranges, exact keyboard timestamps, gaps/restart, no traffic, empty, unavailable, unconfigured, future/duplicate/malformed/missing/digest, browser-only spike, fresh/empty target transitions with theme/keyboard disclosure, live polling and staleness.");
}finally{await browser.close();await new Promise(r=>server.close(r));}
