import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {buildErrorHistory, projectErrorSample, validErrorHistory, errorSeries, ERROR_MAX_BYTES} from "./error-history.mjs";
const raw = JSON.parse(readFileSync(new URL("./fixtures/error-snapshot-v1.json", import.meta.url)));
const now = Date.parse(raw.checkedAt);
const sample = projectErrorSample(raw);
const history = () => buildErrorHistory(null, sample, now, ["hacker-portal"]);
test("v1 fixture is projection-only; preserves source clocks and counters", () => {
  assert.ok(validErrorHistory(history(), now, ["hacker-portal"]));
  const extra = structuredClone(raw); extra.message = "private-secret"; extra.server.stack = "private-secret";
  assert.deepEqual(projectErrorSample(extra), sample);
  assert.ok(!JSON.stringify(history()).includes("private-secret"));
  assert.deepEqual(sample.window, {startedAt: raw.window.startedAt, complete: true});
});
test("malformed, future, duplicate, unordered and extended history fail closed", () => {
  for (const mutate of [h=>h.schemaVersion=2, h=>h.samples[0].message="secret", h=>h.samples[0].server.requestCount=-1,
    h=>h.samples[0].server.error5xxCount=101, h=>h.samples[0].window.complete=false,
    h=>h.samples[0].checkedAt="2026-12-08T16:00:00.000Z", h=>h.samples[0].checkedAt="2026-99-08T15:00:00.000Z",
    h=>h.samples.push(h.samples[0]), h=>h.siteSlugs.push("hacker-portal"), h=>h.samples[0].reported.eventCount=999]) {
    const h=history(); mutate(h); assert.equal(validErrorHistory(h, now), false);
    assert.equal(buildErrorHistory(h,sample,now,["hacker-portal"]).state,"invalid-history");
  }
});
test("deduplication keeps original timestamps; regression and changed duplicates are visible", () => {
  assert.equal(buildErrorHistory(history(),sample,now+300000,["hacker-portal"]).samples.length,1);
  const changed=structuredClone(sample); changed.server.requestCount++;
  assert.equal(buildErrorHistory(history(),changed,now+300000,["hacker-portal"]).state,"out-of-order");
});
test("seven-day, sample and UTF8 byte caps bound retention without fabricated backfill", () => {
  const rows=[];
  for(let i=2015;i>=0;i--) {
    const p=structuredClone(sample); const t=now-i*300000;
    p.checkedAt=new Date(t).toISOString(); p.window.startedAt=new Date(t-900000).toISOString(); p.server.lastObservedAt=p.checkedAt;
    p.reported.startedAt=new Date(t-1800000).toISOString(); p.reported.lastReceivedAt=p.checkedAt; rows.push(p);
  }
  const oversized={...history(),samples:rows};
  // Build a valid capped prior without asking the validator to accept oversized input.
  const h=history(); h.samples=rows.slice(-1000); assert.ok(validErrorHistory(h,now));
  const next=structuredClone(sample); next.checkedAt=new Date(now+300000).toISOString(); next.window.startedAt=new Date(now-600000).toISOString();
  next.reported.startedAt=new Date(now-1500000).toISOString();
  const retained=buildErrorHistory(h,next,now+300000,["hacker-portal"]);
  assert.ok(Buffer.byteLength(JSON.stringify(retained))<=ERROR_MAX_BYTES); assert.ok(retained.samples.length<=2016);
  assert.equal(retained.samples.at(-1).checkedAt,next.checkedAt);
  assert.equal(buildErrorHistory(oversized,null,now,["hacker-portal"]).state,"invalid-history");
  const expired=buildErrorHistory(history(),null,now+8*86400000,["hacker-portal"],"unavailable"); assert.equal(expired.samples.length,0);
});
test("no traffic is not a zero rate; gaps and restarts break lines; browser is separate", () => {
  const zero=structuredClone(sample); Object.assign(zero.server,{requestCount:0,error5xxCount:0,throttle429Count:0,client4xxCount:0,lastObservedAt:null});
  assert.equal(errorSeries([zero],now-1,now)[0].y,null);
  const later=structuredClone(sample); later.checkedAt=new Date(now+900000).toISOString(); later.window.startedAt=new Date(now+800000).toISOString(); later.window.complete=false;
  const points=errorSeries([sample,later],now-1,now+900000); assert.equal(points.length,3); assert.equal(points[1].y,null); assert.equal(points[0].y,5); assert.equal(points[0].browser,2);
});

test("byte-pressure trims only oldest samples and preserves temporal endpoints",()=>{
  const source=history(); source.samples=[];
  for(let i=2015;i>=0;i--){const p=structuredClone(sample),t=now-i*300000;p.checkedAt=new Date(t).toISOString();p.window.startedAt=new Date(t-900000).toISOString();p.server.lastObservedAt=p.checkedAt;p.reported.startedAt=new Date(t-1800000).toISOString();p.reported.lastReceivedAt=p.checkedAt;source.samples.push(p);}
  while(Buffer.byteLength(JSON.stringify(source))>ERROR_MAX_BYTES) source.samples.shift();
  assert.ok(validErrorHistory(source,now));
  const next=structuredClone(sample),t=now+300000;next.checkedAt=new Date(t).toISOString();next.window.startedAt=new Date(t-900000).toISOString();next.server.lastObservedAt=next.checkedAt;next.reported.startedAt=new Date(t-1800000).toISOString();next.reported.lastReceivedAt=next.checkedAt;
  const output=buildErrorHistory(source,next,t,["hacker-portal"]);
  assert.ok(validErrorHistory(output,t));assert.equal(output.samples.at(-1).checkedAt,next.checkedAt);assert.equal(output.samples.length,source.samples.length);assert.equal(output.samples[0].checkedAt,source.samples[1].checkedAt);
  const envelope=JSON.stringify({type:"file",encoding:"base64",size:Buffer.byteLength(JSON.stringify(output)),content:Buffer.from(JSON.stringify(output)).toString("base64").replace(/.{60}/g,"$&\n")});
  assert.ok(Buffer.byteLength(envelope)<1000000);
  console.log(JSON.stringify({samples:output.samples.length,blobBytes:Buffer.byteLength(JSON.stringify(output)),contentsBytes:Buffer.byteLength(envelope),hours:(Date.parse(output.samples.at(-1).checkedAt)-Date.parse(output.samples[0].checkedAt))/3600000}));
});

test("browser interval resets break browser series without breaking the rolling server series",()=>{
  const p=structuredClone(sample), t=now+300000;p.checkedAt=new Date(t).toISOString();p.window.startedAt=new Date(t-900000).toISOString();p.server.lastObservedAt=p.checkedAt;
  p.reported.startedAt=p.checkedAt;p.reported.eventCount=0;p.reported.batchCount=0;p.reported.bytes=0;p.reported.lastReceivedAt=null;
  assert.equal(errorSeries([sample,p],now-1,t).length,2);
  assert.equal(errorSeries([sample,p],now-1,t,"browser").length,3);
  p.reported.startedAt=sample.reported.startedAt;
  p.window.startedAt=new Date(t-1000).toISOString();p.window.complete=false;
  assert.equal(errorSeries([sample,p],now-1,t).length,3);
  assert.equal(errorSeries([sample,p],now-1,t,"browser").length,2);
});

test("verified target changes start an explicit fresh scope; reorder is not a change",()=>{
  const t=now+300000,p=structuredClone(sample);p.checkedAt=new Date(t).toISOString();p.window.startedAt=new Date(t-900000).toISOString();p.server.lastObservedAt=p.checkedAt;p.reported.startedAt=new Date(t-1800000).toISOString();
  const h=buildErrorHistory(history(),p,t,["hackathon-website"]);
  assert.equal(h.samples.length,1);assert.equal(h.samples[0].checkedAt,p.checkedAt);assert.deepEqual(h.targetTransition.previousSiteSlugs,["hacker-portal"]);
  assert.equal(h.targetTransition.previousSampleCheckedAt,sample.checkedAt);assert.ok(validErrorHistory(h,t));
  const empty=buildErrorHistory(history(),null,t,["hackathon-website"],"unavailable");
  const cached=buildErrorHistory(empty,sample,t+300000,["hackathon-website"]);
  assert.equal(cached.samples.length,0);assert.equal(cached.state,"out-of-order");assert.deepEqual(cached.targetTransition,empty.targetTransition);
  const two={...history(),siteSlugs:["hacker-portal","hackathon-website"]};
  const same=buildErrorHistory(two,p,t,["hackathon-website","hacker-portal"]);assert.equal(same.samples.length,2);assert.equal(same.targetTransition,undefined);
});
test("common transition fixture and adversarial boundaries validate consistently",()=>{
  const h=JSON.parse(readFileSync(new URL("./fixtures/error-target-transition-v1.json",import.meta.url)));
  assert.ok(validErrorHistory(h,now));
  for(const mutate of [x=>x.targetTransition.private="secret",x=>x.targetTransition.checkedAt="2099-01-01T00:00:00.000Z",x=>x.targetTransition.previousSiteSlugs=[...x.siteSlugs],x=>x.targetTransition.previousSiteSlugs=["bad/slug"],x=>x.targetTransition.previousSampleCheckedAt=x.samples[0].checkedAt]) {
    const bad=structuredClone(h);mutate(bad);assert.equal(validErrorHistory(bad,now),false);
  }
});

test("a newly read cached source sample before the scope boundary is not backfilled",()=>{
  const t=now+300000, cached=structuredClone(sample);cached.checkedAt=new Date(now+60000).toISOString();cached.window.startedAt=new Date(now-840000).toISOString();
  const h=buildErrorHistory(history(),cached,t,["hackathon-website"],"ready",t);
  assert.equal(h.samples.length,0);assert.equal(h.state,"out-of-order");assert.equal(h.targetTransition.checkedAt,new Date(t).toISOString());assert.ok(validErrorHistory(h,t));
});
