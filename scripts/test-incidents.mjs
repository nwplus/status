import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { resolve, join, extname, sep } from "node:path";
const require = createRequire(resolve(".build/status-page/package.json")), {chromium} = require("playwright");
const dir=resolve(".build/status-page/__sapper__/export"), out=resolve(".local-work/incident-automation");
await mkdir(out,{recursive:true});
const config=JSON.parse(await readFile(".upptimerc.yml","utf8")), snapshot=await readFile(join(dir,"status-snapshot.json"),"utf8");
const mime={".html":"text/html",".js":"text/javascript",".css":"text/css",".json":"application/json",".svg":"image/svg+xml",".png":"image/png"};
const server=createServer(async(req,res)=>{try{let path=resolve(dir,"."+decodeURIComponent(new URL(req.url,"http://localhost").pathname));if(path===dir)path=join(dir,"index.html");if(!path.startsWith(dir+sep)){res.writeHead(404).end();return;}let bytes;try{bytes=await readFile(path);}catch{path=join(dir,"404.html");bytes=await readFile(path);}res.writeHead(200,{"content-type":mime[extname(path)]||"application/octet-stream"}).end(bytes);}catch{res.writeHead(500).end();}});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const origin=`http://127.0.0.1:${server.address().port}`, browser=await chromium.launch({channel:"chrome",headless:true});
const at="2026-12-08T12:00:00.000Z", hostile='<img src=x onerror="window.incidentXss=1">[unsafe](javascript:alert(1))';
const issue=(patch={})=>({number:1,title:"Portal: investigating service disruption "+"long-operation-name".repeat(8),body:"Status: Investigating\n\nInitial public report",state:"open",labels:[{name:"status"},{name:config.sites[1].slug}],created_at:at,updated_at:at,closed_at:null,comments:1,...patch});
const results=[];
try{
 for(const width of [1280,390])for(const theme of ["light","dark"]){
  let current=issue(),comments=[{id:12,body:hostile,created_at:at,updated_at:at}],fail=false,notModified=false,requests=0,conditional=0;
  const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:"block"});
  await context.addInitScript((theme)=>{localStorage.setItem("nwplus-theme",theme);},theme);
  await context.route("https://api.github.com/**",async(route)=>{
   const u=new URL(route.request().url());requests++;
   if(route.request().headers()["if-none-match"])conditional++;
   if(fail){await route.fulfill({status:503,body:"unavailable"});return;}
   if(notModified&&route.request().headers()["if-none-match"]){await route.fulfill({status:304});return;}
   const json=u.pathname.endsWith("/comments")?comments:u.pathname.endsWith("/issues/1")?current:[current];
   await route.fulfill({json,headers:{etag:'"incident-'+current.updated_at+'"', 'access-control-expose-headers':'etag, link, x-ratelimit-reset, retry-after'}});
  });
  await context.route("https://raw.githubusercontent.com/**",route=>route.abort());
  await context.route("https://status.nwplus.io/**",async(route)=>{const u=new URL(route.request().url());if(u.pathname.endsWith("status-snapshot.json")){await route.fulfill({contentType:"application/json",body:snapshot});return;}const r=await fetch(origin+u.pathname);await route.fulfill({status:r.status,contentType:r.headers.get("content-type"),body:Buffer.from(await r.arrayBuffer())});});
  const page=await context.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));await page.clock.install({time:new Date(at)});
  await page.goto(origin);await page.locator('[data-incidents-state="ready"]').first().waitFor();
  assert.equal(requests,1,"active/history/maintenance views share one list request");
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.getByRole("heading",{name:current.title}).waitFor();
  current=issue({title:"Portal: impact identified",body:"Status: Identified\n\nThe affected operation is identified.",updated_at:"2026-12-08T12:05:00.000Z"});
  await page.clock.setFixedTime(new Date(current.updated_at));await page.clock.fastForward(300000);
  await page.getByRole("heading",{name:current.title}).waitFor();assert.equal(requests,2);
  const link=page.getByRole("link",{name:"Incident #1"}).first();await link.focus();assert.equal(await link.evaluate(el=>el===document.activeElement),true);await page.keyboard.press("Enter");
  await page.getByText(hostile,{exact:true}).waitFor();assert.equal(await page.locator('article img, article a[href^="javascript:"]').count(),0);assert.equal(await page.evaluate(()=>window.incidentXss),undefined);
  await page.getByText("The affected operation is identified.",{exact:false}).waitFor();
  current=issue({title:"Portal: monitoring recovery",body:"Status: Monitoring",updated_at:"2026-12-08T12:10:00.000Z"});comments=[...comments,{id:13,body:"Status: Monitoring\n\nRecovery is being verified.",created_at:current.updated_at,updated_at:current.updated_at}];
  await page.clock.setFixedTime(new Date(current.updated_at));await page.clock.fastForward(300000);await page.getByText("Recovery is being verified.",{exact:false}).waitFor();await page.locator("h2 .tag").filter({hasText:"Monitoring"}).waitFor();
  // Body edits and edits to already-posted comments update in-place, without navigation.
  current=issue({title:"Portal restored",state:"closed",closed_at:"2026-12-08T12:15:00.000Z",updated_at:"2026-12-08T12:15:00.000Z",body:"All affected operations restored."});comments[0]={...comments[0],body:hostile+" Edited",updated_at:current.updated_at};
  await page.clock.setFixedTime(new Date(current.updated_at));await page.clock.fastForward(300000);await page.locator("h2 .tag").filter({hasText:"Resolved"}).waitFor();await page.getByText(hostile+" Edited",{exact:true}).waitFor();
  assert.ok(await page.locator("time[datetime]").count()>=3);
  notModified=true;const conditionalResponse=page.waitForResponse(r=>r.url().includes("api.github.com")&&r.status()===304);await page.clock.fastForward(300000);await conditionalResponse;
  assert.ok(conditional>=2);
  fail=true;notModified=false;await page.clock.fastForward(300000);await page.locator('[data-incident-state="unavailable"]').waitFor();await page.getByText("Incident updates unavailable.",{exact:false}).waitFor();assert.equal(await page.locator("h2 .tag").textContent(),"Resolved");
  fail=false;await page.goto(origin);await page.locator('[data-incidents-state="ready"]').first().waitFor();await page.getByRole("heading",{name:"Past incidents",exact:true}).waitFor();await page.getByText("No open incidents. Availability is reported separately below.",{exact:true}).waitFor();await page.getByRole("heading",{name:"Portal restored",exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  assert.deepEqual(errors,[]);
  await page.screenshot({path:join(out,`incidents-${width}-${theme}.png`),fullPage:true,timeout:12000});
  results.push({width,theme,requests,conditional,errors});await context.close();
 }
 await writeFile(join(out,"incident-browser-results.json"),JSON.stringify(results,null,2));
 console.log("Incident mounted checks passed: shared polling, issue/body/comment edits, identified/monitoring/resolved, 304, failed-fetch retention, escaping, keyboard, phone/desktop and both themes.");
}finally{await browser.close();await new Promise(r=>server.close(r));}
