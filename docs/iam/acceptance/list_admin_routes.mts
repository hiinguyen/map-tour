process.env.POSTGRES_DB ??= 'x'; process.env.POSTGRES_USER ??= 'x'; process.env.POSTGRES_PASSWORD ??= 'x';
const { createApp } = await import(process.argv[2]);
const app = createApp();
const out: string[] = [];
function walk(stack: any[], prefix: string) {
  for (const l of stack) {
    if (l.route) { for (const m of Object.keys(l.route.methods)) out.push(`${m.toUpperCase()} ${prefix}${l.route.path}`); }
    else if (l.name === 'router' && l.handle?.stack) {
      const src = l.regexp?.source ?? ''; let p = src.replace(/^\^/, '').replace(/\\\/\?\(\?=\\\/\|\$\)$/, '').replace(/\(\?=\\\/\|\$\)/, '').replace(/\\\//g, '/').replace(/\/\?$/, '');
      if (p === '/' ) p = '';
      walk(l.handle.stack, prefix + p);
    }
  }
}
walk((app as any)._router.stack, '');
console.log([...new Set(out)].filter((r) => r.includes('/api/admin/')).sort().join('\n'));
process.exit(0);
