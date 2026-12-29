// Run on the development branch before qualification. No Git, tag or release writes.
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isUpgrade} from '../backend/src/server/server-update-policy.ts';

export function nextVersion(root) {
  const read = name => readFileSync(join(root,name), 'utf8');
  const from = read('VERSION').trim();
  const parts = from.split('.');
  const version = [parts[0],parts[1],Number(parts[2])+1].join('.');
  if (!isUpgrade(from,version)) throw Error('Invalid current or next release version');
  const edits = new Map([['VERSION', version+'\n']]);
  for (const dir of ['', 'backend/', 'frontend/', 'packages/shared-types/']) {
    const path = dir+'package.json';
    const source = read(path);
    const updated = source.replace(/^(  "version": ")[^"]+"/m, '$1'+version+'"');
    if (JSON.parse(source).version!==from || JSON.parse(updated).version!==version) throw Error('Mismatch: '+path);
    edits.set(path,updated);
  }
  for (const role of ['admin','agent','customer','collector','technician']) {
    const path = 'mobile/'+role+'_app/pubspec.yaml';
    const source = read(path);
    const line = /^version: ([\d.]+)\+(\d+)$/m.exec(source);
    if (!line || line[1]!==from || Number(line[2])>=2099995999) throw Error('Mismatch: '+path);
    edits.set(path,source.replace(line[0],'version: '+version+'+'+(Number(line[2])+1)));
  }
  // These are input labels, never test results or field approvals.
  const checklist = 'docs/qualification/acceptance.json';
  const rows = JSON.parse(read(checklist));
  if (!Array.isArray(rows) || !rows.length ||
      !rows.every(row => row.version === from && row.sha === 'HEAD' && row.field?.state === 'BLOCKED'))
    throw Error('Mismatch: '+checklist);
  edits.set(checklist, JSON.stringify(rows.map(row => ({...row,version})),null,2)+'\n');
  for (const path of ['README.md','docs/RADIUSPLUS-PROGRESS-AR.md']) {
    const source = read(path);
    const label = /^(?:> )?إصدار المصدر \*\*([^*]+)\*\*/gm;
    const matches = [...source.matchAll(label)];
    if (matches.length !== 1 || matches[0][1] !== from) throw Error('Mismatch: '+path);
    edits.set(path, source.replace(label, text => text.replace(from,version)));
  }
  // Validate the entire set before editing anything.
  for (const [path,contents] of edits) writeFileSync(join(root,path),contents);
  return version;
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  console.log('نسخة الخادم والتطبيقات التالية',nextVersion(fileURLToPath(new URL('../',import.meta.url))));
}
