import { test } from 'node:test';
import assert from 'node:assert/strict';
import {parseRemoval} from '../src/server/services/voucher-removal-input.ts';
const selection={scope:'selected',action:'preview',filters:{},ids:['v1']};
const token='a'.repeat(64);
for(const [name,extra] of Object.entries({
  empty:{ids:[]},missing:{ids:undefined},duplicate:{ids:['a','a']},blank:{ids:[' ']},
  invalid:{ids:[' all ']},limit:{ids:Array.from({length:1001},(_,i)=>String(i))},
  string:{ids:'a'},action:{action:'delete'},forged:{actor:'system'},tokenOnPreview:{token},
  missingToken:{action:'confirm'},short:{action:'confirm',token:'a'},
  global:{scope:'all'},filteredIds:{scope:'filtered',filters:{profileId:'p'}},
  unbounded:{scope:'filtered',ids:undefined},missingBatch:{scope:'batch',ids:undefined},
  extraBatchFilter:{scope:'batch',ids:undefined,filters:{batchCode:'a',agentId:'other'}},
  conflicting:{scope:'expired',ids:undefined,filters:{status:'ACTIVE'}},
  whitespace:{filters:{search:'  '}},date:{filters:{createdOn:'2027-02-29'}},
  unknown:{filters:{ownerId:'owner'}},badStatus:{filters:{status:'unknown'}},
  noFilters:{filters:null},wrongFilter:{filters:{agentId:42}},
})){
  test('removal refuses '+name,()=>assert.throws(()=>parseRemoval({...selection,...extra}),{code:'VALIDATION'}));
}
for (const field of ['networkId','routerId','agentId','batchCode','profileId']){
  test('refuse all as '+field,()=>assert.throws(()=>parseRemoval({...selection,filters:{[field]:'all'}})));
  test('bind '+field,()=>assert.equal(parseRemoval({...selection,filters:{[field]:'s'}}).filters[field],'s'));
}
test('canonical order with unique ids',()=>assert.deepEqual(parseRemoval({...selection,ids:['b','a']}).ids,['a','b']));
test('expired does not need a page',()=>assert.equal(parseRemoval({scope:'expired',action:'preview',filters:{}}).filters.status,'EXPIRED'));
test('1000 inclusive',()=>assert.equal(parseRemoval({...selection,ids:Array.from({length:1000},(_,n)=>String(n))}).ids.length,1000));
test('confirm needs opaque token',()=>assert.equal(parseRemoval({...selection,action:'confirm',token}).token,token));
test('literal search retains wildcard characters',()=>assert.equal(parseRemoval({...selection,filters:{search:'0%_1'}}).filters.search,'0%_1'));
