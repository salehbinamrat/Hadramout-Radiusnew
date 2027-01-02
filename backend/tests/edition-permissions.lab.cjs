// Invoked from plan-editions.lab.cjs only, against its disposable database.
const assert = require('node:assert/strict');
const {managePlans}=require('../src/server/owners/plans.ts');
const {authority,newSession}=require('../src/server/owners/authority.ts');

module.exports=async function exercise({db,admin,root,staff,organizationId,input}){
  assert.equal(process.env.V24_DISPOSABLE_DB,'yes');
  assert.equal(new URL(process.env.DATABASE_URL).host,'127.0.0.1:33953');
  const send=(as,data)=>managePlans(as,data);
  const current=await staff('matrix-all',['r1']);
  const {member}=await authority(db,current);
  const all=member.grants;
  let version=member.version;
  const session=async channel=>({credential:{channel,token:await db.$transaction(
    tx=>newSession(tx,member.userId,member.id,channel))}});
  const view={op:'list',search:'role-proof'};
  const create={op:'create',input:{...input,title:'role-proof',ids:['r1'],cost:300,fee:35}};
  const asRoot=root(organizationId);
  const profile=await send(asRoot,create);
  const action=(task,body={})=>({op:'template',routerId:'r1',task,...body});
  const source=async()=>{
    const art=await send(asRoot,action('create',{name:'Allowed'}));
    return {templateId:art.id,version:art.version};
  };
  const {design}=await send(asRoot,action('export',await source()));
  const probes={
    'plans.view':()=>view,
    'plans.create':()=>create,
    'plans.edit':async()=>({op:'edit',profileId:(await send(asRoot,create)).profileId,revision:1,input:create.input}),
    'plans.publish':async()=>({op:'publish',profileId:(await send(asRoot,create)).profileId,revision:1,reason:'اعتماد'}),
    'plans.view_profit':()=>view,
    'plans.manage_agents':()=>({...create,input:{...create.input,agentIds:[],agentChannel:false}}),
    'plans.manage_channels':()=>({...create,input:{...create.input,store:false}}),
    'plans.export':()=>({...view,exportPage:true}),
    'plans.view_history':()=>({...view,historyId:profile.profileId}),
    'templates.create':()=>action('create',{name:'Created'}),
    'templates.edit':async()=>action('edit',{...await source(),name:'Renamed'}),
    'templates.clone':async()=>action('clone',{...await source(),name:'Copy'}),
    'templates.delete':async()=>action('delete',await source()),
    'templates.import':()=>action('import',{design}),
    'templates.export':async()=>action('export',await source()),
    'templates.manage_layout':async()=>action('manage_layout',{...await source(),layout:{...design.a4,rows:10}}),
  };
  async function update(without){
    const revision=await admin({action:'save',organizationId,userId:member.userId,version,
      futureConfirmed:true,policy:{active:true,web:true,app:true,startsAt:'2020-01-01T00:00:00.000Z',
      endsAt:null,grants:all.filter(g=>g.operation!==without)}});
    version=revision.version;
  }
  for(const [permission,command] of Object.entries(probes)){
    const web=await session('web'),app=await session('app');
    for(const person of [asRoot,web,app]){
      const output=await send(person,await command());
      if(permission==='plans.view_profit')assert.equal(output.plans[0].unitMargin,165);
    }
    await update(permission);
    for(const stale of [web,app])await assert.rejects(send(stale,view),/MANAGEMENT_DENIED/);
    for(const channel of ['app','web']){
      const restricted=await session(channel);
      const result=send(restricted,await command());
      if(permission==='plans.view_profit'){
        const rows=(await result).plans;
        assert.ok(rows.length&&rows.every(r=>!('unitMargin' in r)&&r.cost===300));
      }else await assert.rejects(result,/MANAGEMENT_DENIED/);
    }
    await update(null);
    console.log('PASS scoped action, revocation and fresh denial/redaction for web and app',permission);
  }
  console.log('PASS M20 A02 single-grant withdrawals for 12 operations and 4 plan lifecycle actions, root and two channels');
};
