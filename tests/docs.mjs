// Every sample in the docs must compile, and the runnable ones must run.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as C from '../src/index.js';
import { compileWeb, kindOf } from '../src/web.js';
import { nodeAssets } from '../src/assets/node.js';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = (p) => {
  const f = path.join(root, 'std', p + '.ctn');
  return fs.existsSync(f) ? { file: `std/${p}.ctn`, src: fs.readFileSync(f, 'utf8'), std: true } : null;
};
load.asset = nodeAssets();
let bad = 0,
  n = 0;
const one = (name, src) => {
  n++;
  let r;
  const k = kindOf(src);
  if (k !== 'program' || /^fn main\b/m.test(src)) r = compileWeb(name, src, load);
  else {
    r = C.check(name, src, load);
    if (r.ok) r.errors = null;
  }
  if (r.errors) {
    bad++;
    console.log(`FAIL ${name}`);
    r.errors.forEach((e) => console.log(C.render(e, false)));
    return;
  }
  for (const w of r.warnings || []) if (process.argv.includes('-w')) console.log(name, w.message, w.line);
  if (k === 'program' && r.bytes) {
    let out = '';
    try {
      const i = C.loadWasm(new WebAssembly.Module(r.bytes), r.locs, {
        print: (s) => {
          out += s;
        },
        bytes() {},
      });
      i.exports.init();
      i.exports['root' + r.roots.indexOf('main')]();
    } catch (e) {
      bad++;
      console.log(`FAIL ${name}: ${e.message} ${e.at || e.stack}`);
    }
    if (process.argv.includes('-v')) console.log(out);
  }
};
for (const f of [
  'docs/AI-GUIDE.md',
  'README.md',
  ...fs
    .readdirSync(path.join(root, 'docs'))
    .filter((x) => x.endsWith('.md') && x !== 'AI-GUIDE.md')
    .map((x) => 'docs/' + x),
]) {
  if (!fs.existsSync(path.join(root, f))) continue;
  const md = fs.readFileSync(path.join(root, f), 'utf8');
  let k = 0;
  for (const m of md.matchAll(/```(?:curtain|rust)\n([\s\S]*?)```/g)) one(`${f}#${++k}`, m[1]);
}
for (const f of fs.readdirSync(path.join(root, 'examples')))
  if (f.endsWith('.ctn') && !process.argv.includes('--quick'))
    one('examples/' + f, fs.readFileSync(path.join(root, 'examples', f), 'utf8'));
console.log(`${n - bad} of ${n} samples compile and run`);
process.exit(bad ? 1 : 0);
