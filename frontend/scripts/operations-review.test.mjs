import test from 'node:test';
import assert from 'node:assert/strict';
import {incidents, warnings, explain, allocate, profit, capacity, maintenanceBlockers} from '../src/lib/operations-review.ts';

test('one upstream outage groups symptoms and distinguishes conflict, another site and maintenance',()=>{
 const e = {site:'A',id:'wan',state:'down',at:2};
 const both=[e,{...e,site:'B',state:'up'},{...e,id:'radio',parent:'wan'},{...e,id:'power'},
   {...e,id:'switch',maintenance:true},{...e,id:'unknown'},{...e,id:'unknown',state:'up'}];
 const view=incidents(both,'A',['A'],3);
 assert.equal(view.incidents.length,2);
 assert.deepEqual(view.incidents[0].children,['radio']);
 assert.deepEqual(view.uncertain,['unknown']);
 assert.throws(()=>incidents(both,'B',['A'],3));
 assert.equal(incidents(both,'B',['B'],3).incidents.length,0);
 assert.equal(incidents([e],'A',['A'],900002).uncertain.length,1);
});
test('persistent warning, missing telemetry, recovery and replay',()=>{
 const samples=[8,1,null,null,6,7,8,9,2,2,1].map((loss,i)=>({at:i*60000,loss}));
 assert.deepEqual(warnings([...samples,...samples]).map(x=>x.type),['missing','warning','recovery']);
 assert.deepEqual(warnings(samples.map(e=>({...e,maintenance:true}))),[]);
});
test('YER movements reconcile independently of cash delays and conserve shared costs',()=>{
 const a={sales:100000,refunds:0},b={sales:90000,refunds:5000,delayed:20000};
 assert.deepEqual(explain(a,b),{prior:100000,current:85000,sales:-10000,refunds:-5000,delta:-15000,percent:-15});
 assert.equal(explain({...a,sales:0},b).percent,null);
 assert.deepEqual(allocate(60000,[2,1]),[40000,20000]);
 assert.deepEqual(allocate(5,[1,1,1]),[2,2,1]);
 assert.deepEqual(profit(100000,30000,40000),{value:30000,margin:30});
 assert.equal(profit(100000,null,40000),null);
});
test('rolling comparison excludes incomplete and changed histories, independent maintenance gates fail closed',()=>{
 const days=Array.from({length:35},(_,i)=>i%7);
 assert.equal(capacity(days,false).best.mae,0);
 assert.equal(capacity(days,true),null);
 assert.equal(capacity([...days,null],false),null);
 const required=['approved','trusted','compatible','disk','restore','rollback','window'];
 const complete=Object.fromEntries(required.map(k=>[k,true]));
 for (const k of required) assert.equal(maintenanceBlockers({...complete,[k]:false}).length,1);
 assert.deepEqual(maintenanceBlockers(complete),[]);
});
