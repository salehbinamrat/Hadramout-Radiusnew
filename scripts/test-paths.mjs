// Node's native TypeScript loader does not read tsconfig.paths. Resolve only
// workspace source imports. Per-test adapters registered later still run first.
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';

const sources = ['frontend', 'backend'].map(app => new URL('../' + app + '/src/', import.meta.url));
registerHooks({
  resolve(name, context, next) {
    const root = sources.find(url => context.parentURL?.startsWith(url.href));
    if (root && name.startsWith('@/')) {
      for (const suffix of ['', '.ts', '/index.ts']) {
        const url = new URL(name.slice(2) + suffix, root);
        if (url.href.startsWith(root.href) && existsSync(url) && url.pathname.endsWith('.ts')) {
          return { shortCircuit: true, url: url.href };
        }
      }
    }
    return next(name, context);
  },
});
