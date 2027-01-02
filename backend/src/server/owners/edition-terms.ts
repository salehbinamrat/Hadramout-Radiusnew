import {z} from 'zod';
import {deny, type DB} from './authority';
import {normalizeVoucherCreationMode} from '@/lib/voucher-creation-mode';

// The PLAN_DRAFT event is part of the same serializable write as the immutable
// profile. Its PK is also the lookup key for supplemental, non-AAA terms.
// Neither quota bytes nor commercial ownership are reconstructed from this log.
export const loginModes=z.enum(['same','different','username_only']);
export const quotaUnits=z.enum(['B','KB','MB','GB','TB','KiB','MiB','GiB','TiB']);
export const termsId=(profileId:string)=>'edition:'+profileId;
const pointDesign=z.object({
  routerId:z.string().min(1), designId:z.string().regex(/^[a-f0-9]{64}$/),
  name:z.string(), capacity:z.number().int().positive(),
});
const terms=z.object({
  allowImport:z.boolean().default(false),
  store:z.boolean().default(false),
  agentIds:z.array(z.string().min(1)).max(128).default([]),
  points:z.array(pointDesign).max(16).default([]),
  mode:loginModes, unit:quotaUnits.nullable(), cost:z.number().int().nonnegative().nullable(),
  artRouter:z.string().nullable(),
});
export type Terms=z.infer<typeof terms>;
// A point is an explicit, already authorized NAS in the selected scope.
// It never adds a destination, changes the sale owner or creates a new balance.
export function selectedArtwork(defaultId:string|null, terms:Terms|undefined,
  pointId:string|undefined, targets:string[]){
  if(pointId===undefined)return defaultId;
  const point=terms?.points.find(p=>p.routerId===pointId);
  if(!defaultId || !point || !targets.includes(pointId))deny();
  return point.designId;
}
export async function editionTerms(db:DB,org:string,profiles:string[]){
  const rows=profiles.length?await db.managementEvent.findMany({
    where:{id:{in:profiles.map(termsId)},organizationId:org,action:'PLAN_DRAFT'},
    select:{resource:true,evidence:true,id:true},
  }):[];
  const result=new Map<string,Terms>();
  for(const row of rows) {
    if(!row.resource||termsId(row.resource)!==row.id)deny();
    result.set(row.resource,terms.parse(row.evidence));
  }
  return result;
}

export function artworkMode(config:unknown){
  const value=config as {mode?:unknown;items?:{field:string}[]};
  const mode=normalizeVoucherCreationMode(value?.mode);
  if(!mode||!Array.isArray(value.items)||!value.items.some(i=>i.field==='username')||
    (mode==='different'&&!value.items.some(i=>i.field==='password'))) deny();
  return mode;
}
export function effectiveMode(term:Terms|undefined,config:unknown){
  const mode=term?.mode??'same'; // pre-extension private issues always used same
  if(config && mode!==artworkMode(config))deny();
  return mode;
}
