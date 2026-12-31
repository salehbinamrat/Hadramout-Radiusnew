// The installed supervisor builds in a new 0700 tree. Its swap does not carry
// the live tree's ACLs over. Prepare only the Nginx alias, before the switch.
import { execFileSync } from 'node:child_process';
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function panelStage(frontend, commit) {
  const match = /^(\/var\/www\/\.hadramout-stage-([0-9a-f]{40})-[0-9]+)\/frontend$/.exec(frontend);
  if (!match) return;
  if (match[2] !== commit) throw Error('Panel build identity mismatch');
  return match[1];
}

export function prepareStatic(stage) {
  const uid = process.getuid();
  if (!uid || realpathSync(stage) !== stage) throw Error('Unsafe panel build directory');
  const dirs = [], files = [];
  function visit(path, recurse) {
    const stat = lstatSync(path);
    if (stat.uid !== uid) throw Error('Unexpected panel asset owner');
    if (stat.isDirectory()) {
      dirs.push(path);
      if (recurse) for (const entry of readdirSync(path)) visit(join(path, entry), true);
    } else if (recurse && stat.isFile() && stat.nlink === 1) {
      files.push(path);
    } else {
      throw Error('Unexpected panel asset type or link');
    }
  }
  visit(stage, false);
  visit(join(stage, 'frontend'), false);
  visit(join(stage, 'frontend/.next'), false);
  visit(join(stage, 'frontend/.next/static'), true);
  if (!files.some(p => p.endsWith('.js')) || !files.some(p => p.endsWith('.css'))) {
    throw Error('Missing panel static assets');
  }
  // No default ACLs, recursive chmod or privileges. A failed ACL stops the build.
  function grant(paths, mode) {
    for (let i = 0; i < paths.length; i += 64) {
      execFileSync('/usr/bin/setfacl', ['-P', '-m', 'u:www-data:' + mode, '--', ...paths.slice(i, i + 64)]);
    }
  }
  grant(files, 'r--');
  grant(dirs.reverse(), '--x');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const stage = panelStage(process.cwd(), process.env.NEXT_PUBLIC_HADRAMOUT_BUILD_COMMIT);
  if (stage) prepareStatic(stage);
}
