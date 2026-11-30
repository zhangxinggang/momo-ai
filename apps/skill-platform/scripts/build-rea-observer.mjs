// npm exec --package=rea-agents@6.8.0 -- node scripts/build-rea-observer.mjs
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = createRequire(require.resolve('vite'));
const root = process.env.PATH.split(path.delimiter)
  .map((dir) => path.resolve(dir, '../rea-agents'))
  .find(
    (dir) =>
      fs.existsSync(path.join(dir, 'package.json')) &&
      JSON.parse(fs.readFileSync(path.join(dir, 'package.json'))).version === '6.8.0',
  );
if (!root) throw Error('Run with npm exec --package=rea-agents@6.8.0');
const out = fileURLToPath(new URL('../default/browser/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
await esbuild('esbuild').build({
  stdin: {
    contents: `
  export { capturePage } from './dist/browser/CdpPageCapture.js';
  export { captureCdpScreenshot } from './dist/browser/CdpScreenshot.js';
`,
    resolveDir: root,
  },
  outfile: path.join(out, 'rea-observer.cjs'),
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  bundle: true,
  minify: true,
  legalComments: 'eof',
});
for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md'])
  fs.copyFileSync(path.join(root, file), path.join(out, file));
