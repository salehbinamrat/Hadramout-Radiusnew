import { createHash } from 'node:crypto';

import {sheetLayout,type Sheet} from './voucher-sheet.ts';

export function pdfGrid(width:number,height:number,a4:Partial<Sheet>,roll:boolean){
  if(roll)return {cols:1,rows:1,gap:0,margin:0};
  const grid=sheetLayout(width,height,a4);
  return grid?.valid?grid:null;
}

export type DesignVersion = {id:string; updatedAt:Date; capacity?:number};

export function designDigest(templates:DesignVersion[]) {
  return createHash('sha256').update(JSON.stringify(templates.map(t=>[t.id,t.updatedAt.toISOString()]))).digest('hex');
}

export function sheetCount(templates:DesignVersion[]) {
  let previous:string|undefined, left=0, count=0;
  for(const template of templates) {
    if(!template.capacity)return undefined;
    if(previous!==template.id || left===0){
      previous=template.id;
      left=template.capacity;
      count++;
    }
    left--;
  }
  return count;
}
