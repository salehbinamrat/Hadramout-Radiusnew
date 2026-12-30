// One private atomic record; never publish a mismatched permit/signature pair.
import {lstatSync,readFileSync,openSync,writeFileSync,fsyncSync,closeSync,renameSync,unlinkSync} from 'node:fs';
import {dirname} from 'node:path';
import {randomBytes} from 'node:crypto';
import {verifyMaintenancePermit} from './dell42-maintenance-permit.mjs';

export function readPermitState(path) {
  const s=lstatSync(path);
  if(!s.isFile()||s.uid!==process.getuid()||(s.mode&0o777)!==0o600||s.nlink!==1||s.size>8192)throw Error('unsafe permit record');
  const record=JSON.parse(readFileSync(path,'utf8'));
  if(Object.keys(record).sort().join(',')!=='permit,signature'||typeof record.signature!=='string')throw Error('permit record');
  const signature=Buffer.from(record.signature,'base64');
  if(signature.length!==64||signature.toString('base64')!==record.signature)throw Error('signature record');
  return {permit:record.permit,signature};
}

export function validatePermitReplacement(path,permit,signature,pem,expected,now=Date.now()) {
  if(!verifyMaintenancePermit(permit,signature,pem,expected,now))throw Error('new authorization');
  let old;
  try { old=readPermitState(path); } catch(e) { if(e.code!=='ENOENT')throw e; }
  if(old) {
    if(!verifyMaintenancePermit(old.permit,old.signature,pem,expected,old.permit.expiresAt-1))throw Error('old authorization');
    if(Object.keys(permit).some(k=>k!=='expiresAt'&&permit[k]!==old.permit[k]))throw Error('changed authorization');
    if(permit.expiresAt===old.permit.expiresAt) {
      if(!signature.equals(old.signature))throw Error('changed signature');
      return false;
    }
    if(old.permit.expiresAt>now)throw Error('current authorization still valid');
  }
  return true;
}

export function savePermitState(path,permit,signature,pem,expected,now=Date.now()) {
  const parent=dirname(path),s=lstatSync(parent);
  if(!s.isDirectory()||s.uid!==process.getuid()||(s.mode&0o077))throw Error('private directory required');
  if(!validatePermitReplacement(path,permit,signature,pem,expected,now))return;
  const tmp=path+'.'+randomBytes(12).toString('hex')+'.tmp';
  let fd;
  try {
    fd=openSync(tmp,'wx',0o600);
    writeFileSync(fd,JSON.stringify({permit,signature:signature.toString('base64')})+'\n');
    fsyncSync(fd);closeSync(fd);fd=undefined;
    renameSync(tmp,path);
    fd=openSync(parent,'r');fsyncSync(fd);
  } finally {
    if(fd!==undefined)closeSync(fd);
    try {unlinkSync(tmp);}catch(e){if(e.code!=='ENOENT')throw e;}
  }
}
