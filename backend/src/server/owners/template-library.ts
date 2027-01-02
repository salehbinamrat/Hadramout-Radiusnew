import {randomUUID} from 'node:crypto';
import {Prisma} from '@prisma/client';
import {z} from 'zod';
import {parseCardDesign,designImageFromDataUrl,type CardDesign} from '@/lib/voucher-design-file';
import {sheetLayout} from '@/lib/voucher-sheet';
import {validateVoucherDesign} from '@/lib/voucher-design-validation';
import {fingerprint,id,deny,type DB,type Operation} from './authority';
import {artworkMode} from './edition-terms';

export const templateRequest=z.object({
  op:z.literal('template'), routerId:id,
  task:z.enum(['create','edit','clone','delete','import','export','manage_layout']),
  name:z.string().trim().min(1).max(80).regex(/^[^<>\p{Cc}\p{Cf}]+$/u).optional(),
  templateId:id.optional(),version:z.string().datetime().optional(),
  design:z.unknown().optional(),layout:z.unknown().optional(),
}).strict();
type Input=z.infer<typeof templateRequest>;
const simple={columns:3,rows:7,marginMm:6,gapMm:3,distribution:'manual'} as const;

// Never import markup, script, ownership, profile assignments or default status.
// Decode the bounded raster before entering the serializable write transaction.
export async function validateImport(input:Input) {
  if(input.task!=='import'){
    if(input.design!==undefined)deny();
    return;
  }
  const design=parseCardDesign(input.design);
  if(!design.background||/[<>\p{Cc}\p{Cf}]/u.test(design.name))deny();
  await validateVoucherDesign(design);
  return design;
}

export async function library(db:DB,org:string,x:Input,allowed:string[],requireRight:(op:Operation,ids:string[])=>void,
  imported:CardDesign|undefined,record:(id:string,before:string|null,after:string)=>Promise<void>){
  const {routerId,task}=x;
  if(!allowed.includes(routerId))deny();
  const all=[routerId];
  requireRight('templates.view',all);
  requireRight(`templates.${task}`,all);
  const isNew=task==='create'||task==='import'||task==='clone';
  if(isNew)requireRight('templates.create',all);
  if(task==='import')requireRight('templates.manage_layout',all);
  if(task==='manage_layout')requireRight('templates.edit',all);
  const needsSource=task!=='create'&&task!=='import';
  if(needsSource!==!!x.templateId || needsSource!==!!x.version || (task!=='manage_layout' && x.layout!==undefined))deny();
  const previous=x.templateId?await db.voucherTemplate.findUnique({
    where:{id:x.templateId},include:{_count:{select:{profiles:true,routerProfiles:true}}},
  }):null;
  if(needsSource&&(!previous||previous.id!==x.templateId||!previous.isActive||
    previous.updatedAt.toISOString()!==x.version))deny();
  if(previous&&previous.routerId!==routerId){
    if(previous.routerId!==null||task!=='clone')deny();
    const grant=await db.managementResource.findUnique({
      where:{kind_resourceId:{kind,resourceId:grantKey(org,previous)}}});
    if(!grant||grant.organizationId!==org||grant.proof!==previous.id)deny();
  }
  let design=imported;
  if(previous){
    if(task==='delete'){
      if(previous.isDefault||previous._count.profiles||previous._count.routerProfiles)deny();
      // Retire the source only. Frozen editions and batch artwork stay readable.
      const row=await db.voucherTemplate.update({where:{id:previous.id},data:{isActive:false}});
      await record(row.id,x.version!,row.updatedAt.toISOString());
      return {ok:true};
    }
    if(!previous.visualConfig||!previous.backgroundImage)deny();
    const {size,items,mode,fit,a4}=previous.visualConfig as Record<string,unknown>;
    design=parseCardDesign({version:2,name:previous.name,size,items,mode,fit,
      background:designImageFromDataUrl(previous.backgroundImage),
      a4:task==='manage_layout'?x.layout:{...simple,...(a4??{})}});
    if(task==='export'){
      await record(previous.id,x.version!,x.version!);
      return {design};
    }
  }
  if(task==='create'){
    // A minimal server-authored number-only card. Imported art is a distinct right.
    const sharp=(await import('sharp')).default;
    const plain=await sharp({create:{width:2,height:2,channels:3,background:'#ffffff'}}).png().toBuffer();
    design=parseCardDesign({version:2,name:x.name,size:{width:50,height:19},fit:'fill',mode:'username-only',
      a4:{...simple,columns:4,rows:15,gapMm:0,marginMm:5},
      items:[{field:'username',id:'code',x:1,y:4,width:48,height:11,fontPt:13,color:'#132b35',align:'center',bold:true,text:'',fontFamily:'monospace'}],
      background:{type:'image/png',base64:plain.toString('base64')}});
  }
  if(!design?.background||!sheetLayout(design.size.width,design.size.height,design.a4??simple)?.valid)deny();
  artworkMode(design);
  const {size,mode,items,fit,a4,background}=design;
  const visualConfig={size,mode,items,fit,a4:a4??simple} as Prisma.InputJsonObject;
  if((task==='edit'||task==='clone')&&!x.name)deny();
  const row=isNew
    ?await db.voucherTemplate.create({data:{id:randomUUID(),routerId,name:x.name??design.name,
        visualConfig,backgroundImage:'data:'+background.type+';base64,'+background.base64,
        htmlTemplate:'{{username}}'}})
    :await db.voucherTemplate.update({where:{id:previous!.id},data:task==='edit'?{name:x.name}:
      {visualConfig:{...(previous!.visualConfig as Prisma.InputJsonObject),a4:design.a4!}}});
  await record(row.id,x.version??null,row.updatedAt.toISOString());
  return {id:row.id,version:row.updatedAt.toISOString()};
}

// A router-less template is not automatically public. Each grant authorizes
// copying ONE immutable version into one organization. Editing the source
// invalidates the grant but never touches copies that already exist.
const kind='template_copy';
type Artwork={id:string;createdAt:Date;updatedAt:Date};
function grantKey(organizationId:string,t:Artwork){
  return fingerprint(JSON.stringify([organizationId,t.id,t.createdAt,t.updatedAt]));
}
export async function shareTemplate(db:DB,org:string,templateId:string,version:string,allow:boolean){
  const t=await db.voucherTemplate.findUnique({where:{id:templateId},select:{
    id:true,createdAt:true,updatedAt:true,isActive:true,routerId:true,visualConfig:true,backgroundImage:true}});
  if(!t||t.id!==templateId||t.routerId!==null||t.updatedAt.toISOString()!==version)deny();
  await db.managementResource.deleteMany({where:{kind,organizationId:org,proof:templateId}});
  if(allow){
    if(!t.isActive||!t.visualConfig||!t.backgroundImage)deny();
    await db.managementResource.create({data:{kind,organizationId:org,resourceId:grantKey(org,t),proof:t.id}});
  }
}
export async function sharedTemplates(db:DB,org:string,root:boolean,page:number,search:string){
  const grants=await db.managementResource.findMany({where:{kind,organizationId:org},
    select:{resourceId:true,proof:true}});
  if(!root&&!grants.length)return {shared:[],more:false};
  const map=new Map(grants.map(g=>[g.proof,g.resourceId]));
  const rows=await db.voucherTemplate.findMany({
    where:{isActive:true,routerId:null,visualConfig:{not:Prisma.DbNull},backgroundImage:{not:null},
      name:{contains:search},...(!root&&{id:{in:[...map.keys()]}})},
    select:{id:true,name:true,createdAt:true,updatedAt:true},orderBy:{id:'asc'},
    skip:(page-1)*300,take:301,
  });
  return {more:rows.length>300,shared:rows.slice(0,300).flatMap(t=>{
    const granted=map.get(t.id)===grantKey(org,t);
    return granted||root?[{id:t.id,name:t.name,updatedAt:t.updatedAt,granted}]:[];
  })};
}
