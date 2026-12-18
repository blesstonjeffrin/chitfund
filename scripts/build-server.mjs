import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const outFile = path.resolve(process.cwd(), 'dist-server', 'index.mjs');
fs.mkdirSync(path.dirname(outFile), { recursive: true });

await build({
  entryPoints: [path.resolve(process.cwd(), 'server', 'index.ts')],
  outfile: outFile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  packages: 'external',
  sourcemap: true,
  logLevel: 'info',
});
