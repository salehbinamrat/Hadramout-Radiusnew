import test from 'node:test';
import assert from 'node:assert/strict';
import {issueStockParts} from '../src/lib/manager-issue-parts.ts';

for(const total of [1999,2000,2001,5000,10000,25000,25001]){
  test('M37 stock-only boundary and recovery at '+total, async()=>{
    const order={total,batchCode:'fixture',payload:{issueKey:'test',digest:'test'}};
    let accepted=0,lost=true;
    const posted=new Set();
    const calls=[];
    const send=async body=>{
      const {part}=body;
      calls.push(part);
      assert.deepEqual(body,{...order.payload,total,batchCode:order.batchCode,part,stockOnly:true});
      posted.add(part);
      if(lost&&part===2){lost=false;throw Error('lost reply');}
      const issued=Math.min(total,2000*part);
      return {...body,count:issued-2000*(part-1),issued,remaining:total-issued,totalQuantity:total};
    };
    const run=()=>issueStockParts(order,accepted,send,n=>{accepted=n;});
    if(total<=2000||total>25000){
      await assert.rejects(run());
      assert.equal(calls.length,0);
    }else{
      await assert.rejects(run(),/lost reply/);
      assert.equal(accepted,2000);
      await run();
      assert.equal(accepted,total);
      assert.deepEqual(calls.slice(0,3),[1,2,2]);
      assert.equal(posted.size,Math.ceil(total/2000));
    }
  });
}
test('never advance after a mismatched receipt',async()=>{
  await assert.rejects(issueStockParts({total:25000,batchCode:'fixture',payload:{}},0,
    async()=>({part:1,count:2000,issued:2000,remaining:23000,totalQuantity:25000,batchCode:'other'}),()=>assert.fail()),/إيصال/);
});
