import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {predictForest} from '../src/modules/operator/forest-runtime.ts';
import {simulateHistory,makeFeatures,SIMULATOR_VERSION,HOUR,iso} from '../src/modules/operator/simulator-history.ts';
const base=new URL(process.argv[2]);
if(base.protocol!=='https:')throw new Error('Explicit HTTPS origin required');
const tokens=[];let passed=0;
async function call(path,method='GET',body,token){
  const r=await fetch(new URL(path,base),{method,signal:AbortSignal.timeout(90000),headers:{Origin:'https://dude759.github.io','Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},...(body?{body:JSON.stringify(body)}:{})});
  return {status:r.status,data:r.status===204?null:await r.json()};
}
const pass=check=>{passed++;console.log(JSON.stringify({check,result:'PASS'}));};
async function login(role){
  const r=await call('/api/auth/login','POST',{role,email:`${role}@energotransport.test`,password:'Demo12345'});
  assert.equal(r.status,200);tokens.push(r.data.token);return r.data.token;
}
try{
  assert.equal((await call('/api/operator/forecast/simulator')).status,401);
  const operator=await login('operator'),driver=await login('driver');
  for(const method of ['GET','POST'])assert.equal((await call('/api/operator/forecast/simulator',method,method==='POST'?{}:null,driver)).status,403);
  pass('Bearer/operator access enforced');
  const run=await call('/api/operator/forecast/simulator','POST',{},operator);assert.equal(run.status,200);
  const f=run.data.forecast;assert.equal(f.source,'simulator');assert.equal(f.mode,'dynamic_inference');assert.equal(f.points.length,24);
  assert.equal(Date.parse(f.origin),Math.floor(Date.parse(f.generatedAt)/HOUR)*HOUR);
  assert.equal(f.history.hours,336);assert(f.history.confirmedIdleHours>0);assert(f.history.missing>0);
  f.points.forEach((p,i)=>{assert.equal(p.h,i+1);assert.equal(Date.parse(p.time),Date.parse(f.origin)+(i+1)*HOUR);assert(Number.isFinite(p.powerKw)&&p.powerKw>=0);});
  pass('New current-origin run with 24 future hourly horizons, known idle and missing provenance');
  const model=JSON.parse(await readFile(new URL('../assets/forest-v1.json',import.meta.url),'utf8'));
  const rows=simulateHistory(Date.parse(f.origin));
  const expected=predictForest(model,Array.from({length:24},(_,i)=>makeFeatures(rows,Date.parse(f.origin),i+1)));
  for(let i=0;i<24;i++)assert(Math.abs(f.points[i].powerKw-expected[i])<=1e-8);
  assert.equal(f.inputHash,createHash('sha256').update(JSON.stringify({scenario:SIMULATOR_VERSION,origin:iso(Date.parse(f.origin)),rows})).digest('hex'));
  pass('Public values equal independently executed verified model on reproduced as-of history');
  const repeat=await call('/api/operator/forecast/simulator','POST',{origin:f.origin},operator);assert.equal(repeat.status,200);
  assert.notEqual(repeat.data.runId,run.data.runId);assert.deepEqual(repeat.data.forecast.points,f.points);assert.equal(repeat.data.forecast.inputHash,f.inputHash);
  pass('Recalculation produces new run with deterministic points and inputHash');
  const actual=await call('/api/operator/forecast','GET',null,operator);
  assert.equal(actual.data.readiness,'NEEDS_MORE_DATA');assert.equal(actual.data.forecast,null);
  const replay=await call('/api/operator/forecast/demo','GET',null,operator);
  const trusted=JSON.parse(await readFile(new URL('../assets/demo-forecast.json',import.meta.url),'utf8'));
  assert.deepEqual(replay.data.forecast,trusted);assert.equal((await call('/api/workspace','GET',null,operator)).data.forecast,null);
  pass('Actual remains null/NEEDS_MORE_DATA; original historical replay unchanged');
  assert.equal((await call('/api/operator/forecast/simulator','POST',{origin:iso(Date.parse(f.origin)+HOUR)},operator)).status,400);
  assert.equal((await call('/api/operator/forecast/simulator','POST',{features:[],source:'actual'},operator)).status,400);
  pass('Future origin and injected features/source refused');
  await call('/api/auth/logout','POST',{},operator);const again=await login('operator');
  const saved=await call('/api/operator/forecast/simulator','GET',null,again);assert.equal(saved.status,200);assert.equal(saved.data.runId,repeat.data.runId);assert.deepEqual(saved.data.forecast,repeat.data.forecast);
  pass('Relogin reloads exact persisted snapshot, without silent new calculation');
  console.log(JSON.stringify({result:'PASS',passed,runId:repeat.data.runId,forecast:repeat.data.forecast}));
}finally{for(const token of tokens)await call('/api/auth/logout','POST',{},token).catch(()=>{});}
