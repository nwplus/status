import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {readErrorHistory} from "./error-data.mjs";
import {buildErrorHistory,projectErrorSample} from "./error-history.mjs";
import {loadStatus} from "./monitor-data.mjs";
const raw=JSON.parse(readFileSync(new URL("./fixtures/error-snapshot-v1.json",import.meta.url)));
const now=Date.parse(raw.checkedAt);
const hash=(v)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
function fixture(){const h=buildErrorHistory(null,projectErrorSample(raw),now,["hacker-portal"]); return {h, heartbeat:{checkedAt:raw.checkedAt,errorHistorySha256:hash(h)},manifest:{errorHistorySha256:hash(h)}};}
test("consumer accepts common fixture and independently rejects digests, future clocks and projection extensions",async()=>{
  const {h,heartbeat,manifest}=fixture();
  assert.equal((await readErrorHistory(h,heartbeat,manifest,["hacker-portal"],now)).state,"ready");
  assert.equal((await readErrorHistory(h,heartbeat,manifest,["hacker-portal"],now+1200000)).state,"stale");
  assert.equal((await readErrorHistory(h,heartbeat,manifest,["hacker-portal"],now-1)).state,"invalid-history");
  for (const bad of [null,{...h,schemaVersion:2},{...h,samples:[...h.samples,...h.samples]},{...h,private:"secret"}]) {
    assert.equal((await readErrorHistory(bad,heartbeat,manifest,["hacker-portal"],now)).state,"invalid-history");
  }
  assert.equal((await readErrorHistory(h,heartbeat,{errorHistorySha256:"0".repeat(64)},["hacker-portal"],now)).state,"invalid-history");
  assert.equal((await readErrorHistory(null,{},{},["hacker-portal"],now)).state,"not-configured");
});
test("a corrupted optional history never removes independently valid availability", async()=>{
  const snapshot=JSON.parse(readFileSync(new URL("../.build/status-page/static/status-snapshot.json",import.meta.url)));
  const config=JSON.parse(readFileSync(new URL("../.upptimerc.yml",import.meta.url)));
  const original=globalThis.fetch;
  try {
    for(const changed of ["missing","bad-digest","future","duplicate","extended"]){
      const data=structuredClone(snapshot); const {h}=fixture();
      h.checkedAt=data.heartbeat.checkedAt; h.samples=[]; h.siteSlugs=[config.sites[0].slug];
      data.errorHistory=changed==="missing"?null:h;
      if(changed==="future") h.checkedAt="2099-01-01T00:00:00.000Z";
      if(changed==="duplicate") h.samples=[projectErrorSample(raw),projectErrorSample(raw)];
      if(changed==="extended") h.message="private";
      data.heartbeat.errorHistorySha256=data.manifest.errorHistorySha256=changed==="bad-digest"?"0".repeat(64):hash(h);
      globalThis.fetch=async()=>Response.json(data);
      const result=await loadStatus(config);
      assert.equal(result.available,true); assert.equal(result.errors.state,"invalid-history");
      assert.equal(result.sites[0].status,JSON.parse(data.summaryText)[0].status);
    }
  } finally {globalThis.fetch=original;}
});

test("coherent snapshot byte cap rejects oversized network input before decoding",async()=>{
  const original=globalThis.fetch;
  const config=JSON.parse(readFileSync(new URL("../.upptimerc.yml",import.meta.url)));
  try {
    globalThis.fetch=async()=>new Response("{}",{headers:{"content-length":String(16*1024*1024+1)}});
    const result=await loadStatus(config);assert.equal(result.available,false);assert.equal(result.errors.state,"unavailable");
  }finally{globalThis.fetch=original;}
});
