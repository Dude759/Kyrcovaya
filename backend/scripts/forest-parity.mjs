// Cross-runtime acceptance harness; not an HTTP endpoint.
import {readFileSync} from 'node:fs';
import {predictForest} from '../src/modules/operator/forest-runtime.ts';
import {simulateHistory,makeFeatures} from '../src/modules/operator/simulator-history.ts';
const input=JSON.parse(readFileSync(0,'utf8'));
const model=JSON.parse(readFileSync(new URL('../assets/forest-v1.json',import.meta.url),'utf8'));
if(input.operation==='scenario') {
  const rows=simulateHistory(Date.parse(input.origin));
  console.log(JSON.stringify({rows,features:Array.from({length:24},(_,i)=>makeFeatures(rows,Date.parse(input.origin),i+1))}));
} else console.log(JSON.stringify(predictForest(model,input.rows)));
