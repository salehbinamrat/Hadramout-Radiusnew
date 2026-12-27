// Run with Node 24. Source inventory only, no imports from the application.
import { readFileSync, readdirSync } from 'node:fs';
import ts from 'typescript';

const root = new URL('../../', import.meta.url);
const inventory = { pages: [], routes: [], functions: [], actions: [], mobile: [], controls: [], writes: [], guards: [], audits: [], transport: [], responses: [], jobs: [] };
const verbs = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/;
for (const app of ['backend', 'frontend']) {
  const dir = app + '/src/';
  const files = readdirSync(new URL(dir, root), { recursive: true })
    .filter(f => /\.tsx?$/.test(f) && !/\.(?:d|test|spec|stories)\.tsx?$|__tests__/.test(f))
    .map(f => dir + f.replaceAll('\\', '/'));
  if (app === 'backend') files.push('backend/cron-runner.ts');
  for (const file of files.sort()) {
    const source = ts.createSourceFile(file, readFileSync(new URL(file, root), 'utf8'), ts.ScriptTarget.Latest, true);
    const path = '/' + file.split('/').slice(3, -1).filter(s => !s.startsWith('(')).join('/');
    const page = file.startsWith('frontend/src/app/') && file.endsWith('/page.tsx');
    const line = node => source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    const counts = { onClick: 0, onChange: 0, onSubmit: 0 };
    function visit(node) {
      if (ts.isFunctionLike(node) && node.body) {
        const owner = node.name || node.parent?.name;
        inventory.functions.push([file, line(node), owner?.getText().slice(0, 80) || '—']);
      }
      if (ts.isJsxAttribute(node)) {
        const event = node.name.getText();
        if (Object.hasOwn(counts, event)) counts[event]++;
        if (/^on[A-Z]/.test(event)) inventory.actions.push([file, line(node), node.parent.parent.tagName.getText(), event]);
      }
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const name = node.tagName.getText();
        if (/(?:button|submit|link|menuitem)$/i.test(name)) {
          inventory.controls.push([file, line(node), name, node.attributes.properties
            .filter(ts.isJsxAttribute).map(x => x.name.text).filter(x => /^on|^(type|href|disabled|aria-label)$/.test(x))]);
        }
      }
      if (ts.isCallExpression(node) || ts.isTaggedTemplateExpression(node)) {
        const expression = ts.isCallExpression(node) ? node.expression : node.tag;
        const name = ts.isPropertyAccessExpression(expression) ? expression.name.text :
          ts.isIdentifier(expression) ? expression.text : '';
        const kind = /^(?:create|delete|update|upsert)(?:Many)?$|^\$executeRaw$/.test(name) ? 'writes' :
          /(?:permission|allow|auth|operatorScope|tenant|canAccess|role|ownership)/i.test(name) ? 'guards' :
          /audit|recordActivity/i.test(name) ? 'audits' :
          /^(fetch|sendMail|sendMessage|sendNotification|execFile|connect|apiAdmin|apiClient|request)$/.test(name) ? 'transport' :
          /^(json|redirect|error|text|arrayBuffer)$/.test(name) ? 'responses' :
          /^(schedule|enqueue|runJob|setInterval|addJob)$/.test(name) ? 'jobs' : null;
        if (kind) {
          const arg = ts.isCallExpression(node) && node.arguments[0];
          const permission = kind === 'guards' && /permission/i.test(name) && arg && ts.isStringLiteral(arg)
            && /^[a-z0-9_.-]{1,80}$/i.test(arg.text) ? arg.text : '';
          const target = ts.isPropertyAccessExpression(expression) && ts.isPropertyAccessExpression(expression.expression)
            ? expression.expression.name.text : '';
          inventory[kind].push([file, line(node), name, target, permission]);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    if (page) inventory.pages.push({ file, path, ...counts });
    if (!file.startsWith(dir + 'app/api/') || !file.endsWith('/route.ts')) continue;
    const names = [];
    for (const n of source.statements) {
      if (ts.isExportDeclaration(n) && !n.isTypeOnly && n.exportClause && ts.isNamedExports(n.exportClause))
        names.push(...n.exportClause.elements.filter(e => !e.isTypeOnly).map(e => e.name.text));
      if (!n.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
      if (ts.isFunctionDeclaration(n) && n.body) names.push(n.name?.text);
      if (ts.isVariableStatement(n)) names.push(...n.declarationList.declarations.map(d => d.name.getText()));
    }
    inventory.routes.push({ file, path, methods: names.filter(n => verbs.test(n)).sort() });
  }
}
for (const file of readdirSync(new URL('mobile/', root), {recursive:true}).sort()) {
  const name = file.replaceAll('\\', '/');
  if (/^(?:\w+_app|shared_ui)\/lib\/.*\.dart$/.test(name)) inventory.mobile.push('mobile/' + name);
}
console.log(JSON.stringify(inventory));
