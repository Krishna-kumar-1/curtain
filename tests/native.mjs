// The same program must print the same thing through WebAssembly, plain C, and optimised C with SIMD.
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-'));
const bin = path.join(root, 'bin/curtain.js');
let bad = 0;
const src =
  fs.readFileSync(path.join(root, 'tests/core.ctn'), 'utf8') +
  fs.readFileSync(path.join(root, 'tests/edge.ctn'), 'utf8').replace(/\bPoint\b/g, 'Point2');
const f = path.join(T, 'all.ctn'); // turn every test into a function that main calls
let k = 0;
fs.writeFileSync(
  f,
  src.replace(/^test "([^"]*)" \{/gm, () => `fn t${++k}() {`) +
    `\nfn mixed(i: i32) -> f32 {\n  var x = f32(i % 97) * 0.13 - 4.0\n  for k in 0..i % 7 {\n    if x > 9.0 { break }\n    if k == 3 { continue }\n    x = x * 1.3 + sin(x) - atan2(x, 0.5)\n  }\n  if i % 5 == 0 { return -x }\n  match i % 3 { 0 => exp(-abs(x))\n    1 => sqrt(abs(x)) + f32(i / 3)\n    _ => pow(abs(x) + 0.1, 1.7) }\n}\nfn main() {\n${Array.from({ length: k }, (_, i) => `  t${i + 1}()`).join('\n')}\n  let a = par_map(10007, |i| mixed(i))\n  var same = true\n  for i in 0..10007 { if bits(a[i]) != bits(mixed(i)) { same = false } }\n  print(same, a[1], a[2], a[3], a[10006])\n  var h: u32 = 7\n  for v in a { h = hash(h ^ bits(v)) }\n  print("fingerprint {h}")\n}\n`,
);
const run = (c, a) => {
  const r = spawnSync(c, a, { encoding: 'utf8', cwd: T });
  if (r.status) {
    bad++;
    console.log(`FAIL ${c} ${a.join(' ')}\n${r.stderr}`);
  }
  return r.stdout;
};
const wasm = run('node', [bin, 'run', f]);
execFileSync('node', [bin, 'build', f, '--debug', '-o', T + '/d'], { cwd: T });
execFileSync('node', [bin, 'build', f, '-o', T + '/r'], { cwd: T });
const d = run(T + '/d', []),
  r = run(T + '/r', []);
if (wasm !== d || wasm !== r || !wasm.startsWith('true')) {
  bad++;
  console.log('FAIL outputs differ', { wasm, d, r });
} else console.log(`WebAssembly, native and native SIMD agree bit for bit: ${wasm.trim().split('\n').pop()}`);
if (!spawnSync('valgrind', ['--version']).error) {
  const v = spawnSync('valgrind', ['-q', '--leak-check=full', '--error-exitcode=9', T + '/d'], {
    encoding: 'utf8',
    env: { ...process.env, CURTAIN_THREADS: '1' },
  });
  if (v.status) {
    bad++;
    console.log('FAIL memory check\n' + v.stderr.slice(0, 2000));
  } else console.log('valgrind: no leaks, no bad memory access');
}
process.exit(bad ? 1 : 0);
