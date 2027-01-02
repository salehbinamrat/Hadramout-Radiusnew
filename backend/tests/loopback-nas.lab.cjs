// Stateful disposable NAS simulator for D05. Only loopback RADIUS, no SQL,
// management endpoints, router credentials or persistent session state.
const {fork,spawnSync}=require('node:child_process');
const {once}=require('node:events');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');

if (require.main===module) {
  assert.ok(process.send && process.env.NAS_FIXTURE==='loopback');
  let active, counter=0;
  process.on('message',({stage,admission,bytes})=>{
    try {
      const attrs=['Packet-Src-IP-Address = 127.0.0.1','NAS-IP-Address = 127.0.0.1','Message-Authenticator = 0x00'];
      if (stage==='Accounting-On'||stage==='Accounting-Off') {
        if(stage==='Accounting-On') assert.ok(!active && !counter);
        attrs.push('Acct-Session-Id = "'+randomUUID()+'"');
      } else {
        if(stage==='Start') {
          assert.ok(!active && !counter && admission);
          active=admission;
        }
        assert.ok(active && ['Start','Interim-Update','Stop'].includes(stage));
        assert.ok(Number.isSafeInteger(bytes)&&bytes>=0&&counter+bytes<2**32);
        counter+=bytes;
        attrs.push('User-Name = "'+active.user+'"','NAS-Port = 8','Calling-Station-Id = 02:00:00:00:00:01',
          'Acct-Session-Id = "'+active.session+'"','Class = '+active.tag,'Framed-IP-Address = 192.0.2.8',
          'Acct-Session-Time = '+Math.floor(counter/1048576),'Acct-Input-Octets = '+counter,
          'Acct-Input-Gigawords = 0','Acct-Output-Octets = 0');
      }
      attrs.push('Acct-Status-Type = '+stage);
      const response=spawnSync('radclient',['-d',process.env.FR,'-D',process.env.LAB_DICTIONARY,
        '-r','1','-t','4','-x','-S',process.env.LAB_SECRET_FILE+'1','127.0.0.1:38153','acct'],
        {input:attrs.join('\n')+'\n',encoding:'utf8',timeout:10000});
      assert.ok(response.status===0 && response.stdout.includes('Received Accounting-Response'));
      process.send({ok:true,counter});
    } catch { process.send({ok:false}); }
  });
} else {
  module.exports=function boot(){
    const env={NAS_FIXTURE:'loopback'};
    for(const key of ['FR','LAB_DICTIONARY','LAB_SECRET_FILE','PATH','LD_LIBRARY_PATH']) env[key]=process.env[key];
    const nas=fork(__filename,[],{env,execArgv:[],stdio:['ignore','ignore','ignore','ipc']});
    return {
      async send(stage,bytes=0,admission){
        const reply=once(nas,'message',{signal:AbortSignal.timeout(15000)});
        nas.send({stage,bytes,admission});
        const [ack]=await reply;
        assert.ok(ack.ok,'loopback NAS did not receive durable '+stage+' acknowledgement');
        return ack.counter;
      },
      async powerOff(){
        if(nas.exitCode!==null || nas.signalCode!==null)return;
        const exit=once(nas,'exit');
        nas.kill('SIGKILL');
        const [,signal]=await exit;
        assert.equal(signal,'SIGKILL');
      },
    };
  };
}
