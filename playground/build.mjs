// Collects everything the playground page needs into playground/dist.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const here = path.dirname(fileURLToPath(import.meta.url)),
  root = path.resolve(here, '..'),
  out = path.join(here, 'dist');
fs.rmSync(out, { recursive: true, force: true });
for (const d of ['src', 'web']) {
  fs.mkdirSync(path.join(out, d), { recursive: true });
  for (const f of fs.readdirSync(path.join(root, d)))
    if (f.endsWith('.js')) fs.copyFileSync(path.join(root, d, f), path.join(out, d, f));
}
const read = (d) =>
  Object.fromEntries(
    fs
      .readdirSync(path.join(root, d))
      .filter((f) => f.endsWith('.ctn'))
      .map((f) => [f.replace('.ctn', ''), fs.readFileSync(path.join(root, d, f), 'utf8')]),
  );
const bench = fs.existsSync(path.join(root, 'bench/results.json'))
  ? JSON.parse(fs.readFileSync(path.join(root, 'bench/results.json'), 'utf8'))
  : null;
fs.writeFileSync(
  path.join(out, 'data.js'),
  `export const STD = ${JSON.stringify(read('std'), null, 1)};\nexport const EXAMPLES = ${JSON.stringify(read('examples'), null, 1)};\nexport const GUIDE = ${JSON.stringify(fs.readFileSync(path.join(root, 'docs/AI-GUIDE.md'), 'utf8'))};\nexport const BENCH = ${JSON.stringify(bench, null, 1)};\n`,
);
for (const f of ['index.html', 'main.js', 'runner.js'])
  fs.copyFileSync(path.join(here, f), path.join(out, f));
console.log(fs.readdirSync(out, { recursive: true }).join('\n'));
