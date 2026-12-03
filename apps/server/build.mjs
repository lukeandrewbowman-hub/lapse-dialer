import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url)));

await build({
  entryPoints: { index: 'src/index.ts', migrate: 'src/db/migrate.ts', 'create-admin': 'src/scripts/create-admin.ts' },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  // Our shared package is TypeScript source, so it is bundled; npm packages are not.
  external: Object.keys(pkg.dependencies).filter((name) => !name.startsWith('@npd/')),
});
