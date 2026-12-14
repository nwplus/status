import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { observation, evaluate, initialState, defaults, episodeMarker, authorizeResolution } from "./incident-engine.mjs";
import { reconcile } from "./incident-reconcile.mjs";
import { metricRows, metricBody, deliverMetrics } from "./incident-metrics.mjs";
import { GitHub, StateStore } from "./incident-github.mjs";
import { initialize } from "./init-incident-state.mjs";
import { grafanaIncidentRule } from "./incident-grafana-rule.mjs";
import { createIncidentClient, incidentPhase, publicIssue, publicComment } from "./incident-data.mjs";
const base = Date.parse("2026-12-08T12:00:00.000Z"), iso = (t) => new Date(t).toISOString();
const config = {owner: "nwplus", repo: "status", sites: [{slug: "portal", name: "Portal", url: "https://portal.example.com"}], monitoring: {sites: [{slug: "portal", job: "portal", probes: ["Montreal"]}]}};
const settings = {version: 1, enabled: false, serverSiteSlugs: ["portal"], thresholds: defaults};
const row = (at, probe = "healthy", server = "unknown") => ({portal: {probe: {at: iso(at), value: probe}, server: {at: iso(at), activityAt: iso(at), value: server}}});
function run(sequence) {let s = initialState(); sequence.forEach(([min, p, e]) => {s = evaluate(s, row(base + min * 60000, p, e), base + min * 60000);}); return s;}
function episode(kind = "probe") {return run([[0, kind === "probe" ? "bad" : "healthy", kind === "server" ? "bad" : "unknown"], [5, kind === "probe" ? "bad" : "healthy", kind === "server" ? "bad" : "unknown"], [10, kind === "probe" ? "bad" : "healthy", kind === "server" ? "bad" : "unknown"]]);}
const hash = (s) => createHash("sha256").update(s).digest("hex");
function publication(at = base, status = "up") {
  const availability = {portal: [{checkedAt: iso(at), status}]}, response = {portal: [100]};
  const summaryText = JSON.stringify([{slug: "portal", url: config.sites[0].url, status}]);
  const h = {publisher: "grafana-cloud-status-publisher/v1", publisherVersion: 1, publisherWindowKey: 42, checkedAt: iso(at), summarySha256: hash(summaryText), responseHistorySha256: hash(JSON.stringify(response)), availabilityHistorySha256: hash(JSON.stringify(availability)), sites: [{...config.sites[0], job: "portal", probes: ["Montreal"], checkedAt: iso(at), status}]};
  return {summaryText, heartbeat: h, manifest: h, availabilityHistoryText: JSON.stringify(availability), responseHistoryText: JSON.stringify(response)};
}
function errorHistory(at, patch = {}) {
  return {schemaVersion: 1, checkedAt: iso(at), retentionSeconds: 604800, maxSamples: 2016, maxBytes: 716800, pollSeconds: 300, siteSlugs: ["portal"], state: "ready", samples: [{checkedAt: iso(at), window: {startedAt: iso(at - 900000), complete: true}, server: {requestCount: 20, error5xxCount: 1, throttle429Count: 0, client4xxCount: 0, lastObservedAt: iso(at), ...patch}, reported: {eventCount: 0, batchCount: 0, bytes: 0, startedAt: iso(at), lastReceivedAt: null}}]};
}
async function obs(patch = {}, historyPatch = {}, alter = () => {}) {
  const p = publication(), h = errorHistory(base, historyPatch); Object.assign(p.heartbeat, {errorHistorySha256: hash(JSON.stringify(h)), errorHistoryCollectionState: "written"}, patch); alter(p, h);
  return observation(config, p, h, base, settings);
}
test("trusted prolonged probe downtime and sustained 5xx each create one episode only after 10m", () => {
  assert.equal(run([[0,"bad"],[5,"bad"]]).services.portal.episode, null);
  for (const kind of ["probe", "server"]) {const s = episode(kind); assert.deepEqual(s.services.portal.episode.causes, [kind]); assert.equal(evaluate(s, row(base+600000, kind === "probe" ? "bad" : "healthy", kind === "server" ? "bad" : "unknown"), base+600000).services.portal.episode.id, s.services.portal.episode.id);}
});
test("single spikes, gaps, unknown and repeated old samples cannot sustain a trigger", () => {
  for (const sequence of [[[0,"bad"],[5,"healthy"],[10,"bad"]], [[0,"bad"],[10,"bad"]], [[0,"bad"],[5,"unknown"],[10,"bad"]], [[0,"bad"],[0,"bad"],[0,"bad"]]]) assert.equal(run(sequence).services.portal.episode, null);
});
test("recovery needs two actual healthy observations; stale, repeated, malformed and gaps never clear", () => {
  let s = episode();
  s = evaluate(s, row(base+900000), base+900000); assert.equal(s.services.portal.episode.recoveredAt, null);
  s = evaluate(s, row(base+900000), base+900000); assert.equal(s.services.portal.episode.recoveredAt, null);
  s = evaluate(s, row(base+1200000), base+1200000); assert.equal(s.services.portal.episode,null); assert.ok(s.services.portal.pendingClosures[0].recoveredAt); assert.equal(s.services.portal.notification.state,"resolved");
  let g = episode(); g = evaluate(g, row(base+900000), base+900000); g = evaluate(g, row(base+1500000), base+1500000); assert.equal(g.services.portal.episode.recoveredAt, null);
  let u = episode(); u = evaluate(u, row(base+900000), base+900000); u = evaluate(u, {portal: {probe: {at: "bad", value:"healthy"}}}, base+1200000); assert.equal(u.services.portal.episode.recoveredAt, null);
});
test("one service episode coalesces causes and requires both to recover", () => {
  let s = episode(); for (const min of [15,20,25]) s = evaluate(s,row(base+min*60000,"bad","bad"),base+min*60000);
  assert.deepEqual(s.services.portal.episode.causes,["probe","server"]); assert.equal(s.services.portal.episode.recoveredAt,null);
});
test("manual closure suppresses reopening until trusted recovery rearms", () => {
  let s = episode(); const id=s.services.portal.episode.id; s.services.portal.episode.humanClosed=true; authorizeResolution(s.services.portal,s.services.portal.episode,new Date(base+600000).toISOString(),"human-closure");
  s=evaluate(s,row(base+900000,"bad"),base+900000); assert.equal(s.services.portal.episode.id,id);
  for(const min of [20,25]) s=evaluate(s,row(base+min*60000),base+min*60000);
  assert.equal(s.services.portal.episode,null); assert.ok(s.services.portal.pendingClosures[0].recoveredAt); assert.equal(s.services.portal.notification.state,"resolved"); // A fresh issue read, not the reducer, rearms closure.
});
test("hash, topology, publisher, stale and future gates fail closed", async () => {
  assert.equal((await obs()).portal.server.value,"bad");
  for(const patch of [{publisher:"browser"},{summarySha256:"0".repeat(64)},{errorHistoryCollectionState:"unavailable"}]) {const result=await obs(patch); assert.equal(result.portal.server.value,"unknown");}
  for(const delta of [-900000,60000]) {const p=publication(base+delta); const r=await observation(config,p,null,base,settings); assert.equal(r.portal.probe.value,"unknown");}
  const p=publication(); p.heartbeat.sites[0].probes=["other"]; assert.equal((await observation(config,p,null,base,settings)).portal.probe.value,"unknown");
});
test("browser reports, low volume, expected 4xx, 429 and warmup do not publish server outages",async()=>{
  for(const patch of [{requestCount:19,error5xxCount:1},{requestCount:100,error5xxCount:0,client4xxCount:100},{requestCount:100,error5xxCount:0,client4xxCount:80,throttle429Count:80}]) assert.notEqual((await obs({},patch)).portal.server.value,"bad");
  const r=await obs({}, {}, (p,h)=>{h.samples[0].window.complete=false;p.heartbeat.errorHistorySha256=hash(JSON.stringify(h));}); assert.equal(r.portal.server.value,"unknown");
  const b=await obs({}, {error5xxCount:0},(p,h)=>{h.samples[0].reported={eventCount:100,batchCount:2,bytes:300,startedAt:iso(base),lastReceivedAt:iso(base)};p.heartbeat.errorHistorySha256=hash(JSON.stringify(h));}); assert.equal(b.portal.server.value,"healthy");
});
test("overlapping rolling windows are evaluated independently, never summed; unchanged activity cannot recover",async()=>{
  let s=initialState();
  for(const min of [0,5,10]) {const p=publication(base+min*60000),h=errorHistory(base+min*60000,{requestCount:10,error5xxCount:1});Object.assign(p.heartbeat,{errorHistoryCollectionState:"written",errorHistorySha256:hash(JSON.stringify(h))});s=evaluate(s,await observation(config,p,h,base+min*60000,settings),base+min*60000);}
  assert.equal(s.services.portal.episode,null);
  s=episode("server"); let rows=row(base+900000,"healthy","healthy"); s=evaluate(s,rows,base+900000); rows=row(base+1200000,"healthy","healthy");rows.portal.server.activityAt=iso(base+900000);s=evaluate(s,rows,base+1200000);assert.equal(s.services.portal.episode.recoveredAt,null);
});
function fake() {
 const issues=[], comments=[]; let creates=0, posts=0, closes=0, saves=0;
 const github={listIssues:async()=>structuredClone(issues),listComments:async()=>structuredClone(comments),createIssue:async(body)=>{creates++;const i={...body,number:1,state:"open",user:{login:"github-actions[bot]"}};issues.push(i);return structuredClone(i);},createComment:async(n,body)=>{posts++;comments.push({body});},closeIssue:async()=>{closes++;issues[0].state="closed";}};
 return {github,issues,comments,save:async()=>{saves++;},counts:()=>({creates,posts,closes,saves})};
}
test("issue creation/re-evaluation and recovery comment/close are idempotent",async()=>{
 let s=episode(),f=fake();for(let i=0;i<2;i++)await reconcile(s,{...f,config,enabled:true});assert.equal(f.counts().creates,1);
 for(const min of [15,20]) s=evaluate(s,row(base+min*60000),base+min*60000);
 await reconcile(s,{...f,config,enabled:true});await reconcile(s,{...f,config,enabled:true});assert.equal(f.counts().posts,1);assert.equal(f.counts().closes,1);
});
test("ambiguous create reconciles a published marker; absent outcome never blindly repeats",async()=>{
 const f=fake(),s=episode(),normal=f.github.createIssue;f.github.createIssue=async(body)=>{await normal(body);throw new Error("lost response");};
 await assert.rejects(reconcile(s,{...f,config,enabled:true}),/lost response/);await reconcile(s,{...f,config,enabled:true});assert.equal(f.counts().creates,1);
 const g=fake(),u=episode();g.github.createIssue=async()=>{throw new Error("timeout");};await assert.rejects(reconcile(u,{...g,config,enabled:true}));await assert.rejects(reconcile(u,{...g,config,enabled:true}),/Uncertain issue/);
});
test("ambiguous recovery comment is reconciled, not duplicated",async()=>{
 let s=episode(),f=fake();await reconcile(s,{...f,config,enabled:true});for(const min of [15,20])s=evaluate(s,row(base+min*60000),base+min*60000);
 const normal=f.github.createComment;f.github.createComment=async(n,b)=>{await normal(n,b);throw new Error("lost");};await assert.rejects(reconcile(s,{...f,config,enabled:true}));await reconcile(s,{...f,config,enabled:true});assert.equal(f.counts().posts,1);assert.equal(f.counts().closes,1);
});
test("disabled mode and lost CAS never call an issue writer",async()=>{
 const f=fake(),s=episode();await reconcile(s,{...f,config});assert.equal(f.counts().creates,0);
 await assert.rejects(reconcile(s,{...f,config,enabled:true,save:async()=>{throw new Error("ref conflict");}}));assert.equal(f.counts().creates,0);
});
test("two concurrent deliveries with a CAS reservation make at most one issue",async()=>{
 const f=fake();let revision=0;
 const worker=async()=>{let expected=0;return reconcile(episode(),{...f,config,enabled:true,save:async()=>{if(expected!==revision)throw new Error("CAS");revision++;expected=revision;}});};
 const results=await Promise.allSettled([worker(),worker()]);assert.equal(results.filter(r=>r.status==="rejected").length,1);assert.equal(f.counts().creates,1);
});
test("untrusted issue marker cannot authorize adoption/closure",async()=>{
 const f=fake(),s=episode();f.issues.push({number:5,body:episodeMarker(s.services.portal.episode.id),state:"open",user:{login:"stranger"},labels:["status","portal","incident-automation"]});await assert.rejects(reconcile(s,{...f,config,enabled:true}),/identity/);assert.equal(f.counts().closes,0);
});
test("metrics stay Grafana-owned, stable cardinality, no false recovery, valid remote-write envelope",async()=>{
 const s=episode("server"),rows=metricRows(s,row(base+600000,"healthy","unknown"),base+600000,["portal"]);assert.equal(rows[0].value,1);
 assert.deepEqual(metricRows(initialState(),row(base,"healthy","unknown"),base,["portal"]),[]);
 const b=metricBody(rows,["portal"]);let pos=0,len=0,shift=0;while(true){const v=b[pos++];len|=(v&127)<<shift;if(!(v&128))break;shift+=7;}
 const tag=b[pos++];let n=(tag>>2)+1;if(tag>>2===60)n=b[pos++]+1;else if(tag>>2===61){n=b.readUInt16LE(pos)+1;pos+=2;}
 assert.equal(n,len);assert.equal(b.length-pos,len);assert.ok(b.subarray(pos).includes(Buffer.from("nwplus_status_server_incident_active")));assert.ok(!b.includes(Buffer.from("token")));
 const sent=[];const options={url:"https://prometheus-test.grafana.net/api/prom/push",allowedHost:"prometheus-test.grafana.net",user:"synthetic",token:"fixture",fetchImpl:async(u,o)=>{sent.push(o);return {ok:true};}};
 await deliverMetrics(rows,options,["portal"]);await deliverMetrics(rows,options,["portal"]);assert.deepEqual(sent[0].body,sent[1].body);assert.equal(sent[0].redirect,"error");
 await assert.rejects(deliverMetrics(rows,{...options,url:"https://elsewhere.example/api/prom/push"},["portal"]));
 await assert.rejects(deliverMetrics(rows,{...options,fetchImpl:async()=>({ok:false,status:503})},["portal"]),/503/);
});
const issue=(patch={})=>({number:1,title:"Portal incident",body:"Status: Investigating",state:"open",created_at:iso(base),updated_at:iso(base),closed_at:null,user:{id:7,login:"maintainer",type:"User"},author_association:"MEMBER",labels:[{name:"status"}],comments:0,...patch});
test("human edits, phases and closure survive public projection without arbitrary fields",()=>{
 const hostile='<img src=x onerror="alert(1)">';let i=publicIssue(issue({body:hostile,private:"drop"}));assert.equal(i.body,hostile);assert.equal(i.private,undefined);
 assert.equal(incidentPhase(i,[publicComment({id:1,body:"Status: Monitoring",created_at:iso(base+300000),updated_at:iso(base+300000),user:{id:7,login:"maintainer",type:"User"},author_association:"MEMBER"})]),"Monitoring");assert.equal(incidentPhase(publicIssue(issue({labels:[{name:"status"},{name:"identified"}]}))),"Identified");
 assert.equal(incidentPhase(publicIssue(issue({state:"closed",closed_at:iso(base+600000)}))),"Resolved");
 assert.throws(()=>publicIssue(issue({labels:[]})));assert.throws(()=>publicComment({id:1,body:"x"}));
});
test("anonymous client paginates, conditional 304 refreshes and errors remain unavailable",async()=>{
 let count=0;const requests=[];const client=createIncidentClient(config,async(url,opt)=>{requests.push({url,opt});count++; if(count===1)return new Response(JSON.stringify([issue()]),{headers:{etag:'"a"'}});return new Response(null,{status:304});},()=>base);
 assert.equal((await client.list()).issues.length,1);assert.equal((await client.list()).issues.length,1);assert.equal(requests[1].opt.headers["If-None-Match"],'"a"');assert.ok(!requests[0].opt.headers.Authorization);
 const bad=createIncidentClient(config,async()=>new Response("{}",{status:429}),()=>base);await assert.rejects(bad.list(),/rate limited/);await assert.rejects(bad.list(),/rate limited/);
 const pages=[];const multi=createIncidentClient(config,async(url)=>{pages.push(url);return new Response(JSON.stringify([issue({number:pages.length})]),{headers:pages.length===1?{link:'<https://api.github.com/unused>; rel="next"'}:{}});});assert.equal((await multi.list()).issues.length,2);assert.equal(pages.length,2);
});
test("GitHub adapter fails closed on incomplete pagination and uses a fixed authenticated host",async()=>{
 const urls=[];const gh=new GitHub({repository:"nwplus/status",token:"fixture",fetchImpl:async(url)=>{urls.push(url);return new Response("[]");}});await gh.listIssues();assert.ok(urls[0].startsWith("https://api.github.com/repos/nwplus/status/"));assert.throws(()=>new GitHub({repository:"other/repo",token:"fixture"}));
 const store=new StateStore({request:async()=>null},["portal"]);await assert.rejects(store.load(),/initialized explicitly/);
});
test("configuration and workflow are double-gated; no Slack secret exists",async()=>{
 const c=JSON.parse(await readFile("incident-automation.json","utf8"));assert.equal(c.enabled,true);assert.equal(c.notifications.enabled,true);assert.deepEqual(c.serverSiteSlugs,["hacker-portal"]);
 const w=await readFile(".github/workflows/incidents.yml","utf8");assert.ok(w.includes("vars.INCIDENT_AUTOMATION_ENABLED == 'true'"));assert.ok(!/SLACK_|slack\.com/.test(w));assert.ok(w.includes("cancel-in-progress: false"));
});

test("uncertain create cannot be forgotten merely because telemetry recovered",async()=>{
 let s=episode(), f=fake();f.github.createIssue=async()=>{throw new Error("lost");};await assert.rejects(reconcile(s,{...f,config,enabled:true}));
 for(const min of [15,20])s=evaluate(s,row(base+min*60000),base+min*60000);
 await assert.rejects(reconcile(s,{...f,config,enabled:true}),/Uncertain issue/);assert.ok(s.services.portal.pendingClosures.length);assert.equal(s.services.portal.notification.state,"resolved");
});
test("human reopen is observed before rearming a recovered manually closed episode",async()=>{
 let s=episode(), f=fake();await reconcile(s,{...f,config,enabled:true});f.issues[0].state="closed";await reconcile(s,{...f,config,enabled:true});assert.equal(s.services.portal.episode.humanClosed,true);
 f.issues[0].state="open";await reconcile(s,{...f,config,enabled:true});assert.equal(s.services.portal.episode.humanClosed,false);
 for(const min of [15,20])s=evaluate(s,row(base+min*60000),base+min*60000);
 await reconcile(s,{...f,config,enabled:true});assert.equal(f.counts().closes,1);assert.equal(s.services.portal.episode,null);
});
test("state init reconciles an ambiguous ref response and never resets an existing branch",async()=>{
 let exists=false,posts=0;const gh={request:async(path,opt={})=>{if(path.includes("/git/ref/"))return exists?{object:{sha:"commit"}}:null;if(path==="/git/trees")return {sha:"tree"};if(path==="/git/commits")return {sha:"commit"};if(path==="/git/refs"){posts++;exists=true;throw new Error("lost response");}throw new Error("unexpected");}};
 assert.equal(await initialize(gh),"commit");assert.equal(posts,1);await assert.rejects(initialize(gh),/already exists/);assert.equal(posts,1);
});
test("state writes use a fresh tree and non-force ref CAS, preserving unrelated main",async()=>{
 const calls=[];const gh={request:async(path,opt={})=>{calls.push({path,opt});return {sha:path==="/git/trees"?"tree":"new"};}};
 const store=new StateStore(gh,["portal"]);store.head="old";await store.save(initialState());
 assert.deepEqual(calls[0].opt.body.tree.map(x=>x.path),["state.json"]);assert.deepEqual(calls[1].opt.body.parents,["old"]);assert.deepEqual(calls[2].opt.body,{sha:"new",force:false});assert.ok(calls[2].path.endsWith("incident-state"));
});
test("Grafana rule is paused, per-service, keep-last and uses only the existing receiver",()=>{
 const r=grafanaIncidentRule({folderUid:"verified-folder",datasourceUid:"grafanacloud-prom",orgID:1});assert.equal(r.isPaused,true);assert.equal(r.notification_settings.receiver,"nwPlus dev alerts");assert.equal(r.noDataState,"KeepLast");assert.equal(r.execErrState,"KeepLast");assert.ok(r.data[0].model.expr.includes("last_over_time(nwplus_status_server_incident_active"));assert.ok(r.notification_settings.group_by.includes("service"));assert.throws(()=>grafanaIncidentRule({}));
});

test("a stale episode cannot be created because another service is current",async()=>{
 const f=fake();let s=episode();s=evaluate(s,{portal:{probe:{at:null,value:"unknown"},server:{at:null,value:"unknown"}}},base+1200000);
 await reconcile(s,{...f,config,enabled:true});assert.equal(f.counts().creates,0);
});
test("unchanged time with changed values and out-of-order observations break qualification",()=>{
 let s=run([[0,"bad"],[5,"bad"]]);s=evaluate(s,row(base+300000,"healthy"),base+300000);s=evaluate(s,row(base+600000,"bad"),base+600000);assert.equal(s.services.portal.episode,null);
 s=run([[0,"bad"],[5,"bad"]]);s=evaluate(s,row(base+60000,"bad"),base+300000);s=evaluate(s,row(base+600000,"bad"),base+600000);assert.equal(s.services.portal.episode,null);
});

test("missing repository labels block before issue creation without provisioning labels",async()=>{
 const calls=[];const gh=new GitHub({repository:"nwplus/status",token:"fixture",fetchImpl:async(url,opt)=>{calls.push({url,opt});return Response.json([{name:"status"}]);}});
 await assert.rejects(gh.requireLabels(["portal"]),/labels are missing/);assert.equal(calls.length,1);assert.equal(calls[0].opt.method,"GET");
});

test("probe-only incidents never emit metrics and a concurrent failed probe owns new outage delivery",()=>{
 assert.deepEqual(metricRows(episode(),row(base+600000,"bad"),base+600000,["portal"]),[]);
 const s=episode("server");assert.deepEqual(metricRows(s,row(base+600000,"bad","bad"),base+600000,["portal"]),[]);
 assert.equal(metricRows(s,row(base+600000,"healthy","bad"),base+600000,["portal"])[0].value,1);
});
