// Run with Node 24. Source inventory only, no imports from the application.
import { readFileSync, readdirSync } from 'node:fs';
import ts from 'typescript';

const root = new URL('../../', import.meta.url);
const inventory = { pages: [], routes: [], functions: [], actions: [], mobile: [] };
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
