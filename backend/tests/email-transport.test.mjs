import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import ts from 'typescript';
import nodemailer from 'nodemailer';

// Keep SMTP entirely in memory, including when exercising the test message path.
function lab({failSend=false,failLog=false}={}){
  const rows=[],logs=[],messages=[];
  const settings={enabled:true,fromName:'المكلا',fromEmail:'notice@example.invalid',smtpPassword:'fixture'};
  const transport=nodemailer.createTransport({streamTransport:true,buffer:true});
  const deps={
    'server-only':{},'@/server/crypto/secret-vault':{decryptSecret:()=>''},
    '@/server/crypto/secure-random':{secureRandomId:()=>String(rows.length)},
    '@/server/logger':Object.fromEntries(['logError','logWarn','logInfo'].map(k=>[k,(...args)=>logs.push(args.map(String))])),
    '@/lib/timezone':{formatWIB:()=>'',getCurrentTimezone:()=>'Asia/Aden'},
    '@/server/db/client':{prisma:{
      emailSettings:{findFirst:async()=>settings},
      emailHistory:{create:async({data})=>{
        rows.push(data);
        if(failLog)throw Error('fixture database error');
      }},
    }},
    nodemailer:{createTransport:()=>({sendMail:async options=>{
      if(failSend)throw Object.assign(Error('sensitive-server-response'),{code:'EAUTH'});
      const message=await transport.sendMail(options);
      messages.push(message.message);
      return message;
    }})},
  };
  const source=readFileSync(new URL('../src/server/services/notifications/email.service.ts',import.meta.url),'utf8');
  const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const out={};
  new Function('require','exports',js)(id=>{
    assert.ok(Object.hasOwn(deps,id),id);
    return deps[id];
  },out);
  return {mailer:out.EmailService,logs,rows,messages};
}

for(const attempt of ['send','sendTest']){
  const email='subscriber@example.invalid';
  const send=mailer=>attempt==='send'?mailer.send({to:email,subject:'اختبار',html:'<p>10,000 YER</p>'}):mailer.sendTest(email);
  test(attempt+' returns one safe failure on SMTP rejection, even when history is unavailable',async()=>{
    for(const failLog of [false,true]){
      const {mailer,rows,logs}=lab({failSend:true,failLog});
      const reply=await send(mailer);
      assert.equal(reply.success,false);
      assert.match(reply.error,/مصادقة/);
      assert.equal(rows.length,1);
      assert.equal(rows[0].status,'failed');
      assert.equal(rows[0].error,reply.error);
      assert.doesNotMatch(JSON.stringify([reply,rows,logs]),/sensitive-server-response|fixture database error/);
    }
  });
  test(attempt+' never retries a submitted message or records a false failure if only history fails',async()=>{
    for(const failLog of [false,true]){
      const {mailer,rows,messages}=lab({failLog});
      const reply=await send(mailer);
      assert.equal(reply.success,true);
      assert.equal(Boolean(reply.warning),failLog);
      assert.equal(messages.length,1);
      assert.match(messages[0].toString(),/To: subscriber@example.invalid/);
      assert.deepEqual(rows.map(row=>row.status),['sent']);
    }
  });
}
