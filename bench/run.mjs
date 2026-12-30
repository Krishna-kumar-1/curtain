// Runs every benchmark and writes results.json. Best of five runs (one for Python).
import { execFileSync as x } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
process.chdir(path.dirname(fileURLToPath(import.meta.url)));
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-'));
const v = (c, a = ['--version']) => x(c, a, { encoding: 'utf8' }).split('\n')[0];
x('clang', ['-O3', '-march=native', '-w', 'src/bench.c', '-o', T + '/c', '-lm']);
x('rustc', [
  '-C',
  'opt-level=3',
  '-C',
  'target-cpu=native',
  '-A',
  'warnings',
  'src/bench.rs',
  '-o',
  T + '/rs',
]);
x('go', ['build', '-o', T + '/go', 'src/bench.go']);
const K = {
  fib: 'Function calls: fib(40)',
  nbody: 'Physics: 2 million steps of 5 planets',
  sort: 'Sorting 3 million numbers',
  mandel: 'Pictures: 1600×1200 Mandelbrot',
};
const tests = [];
for (const k in K) {
  x('node', ['../bin/curtain.js', 'build', `src/${k}.ctn`, '--release', '--tune', '-o', `${T}/${k}`]);
  const best = (c, a, n = 5) => {
    let b = Infinity,
      r;
    for (let i = 0; i < n; i++) {
      const o = x(c, a, { encoding: 'utf8' }).trim().split(' ');
      r = o[0];
      b = Math.min(b, +o[1]);
    }
    return [r, b];
  };
  const rows = [
    ['Curtain', ...best(`${T}/${k}`, [])],
    ['C', ...best(T + '/c', [k])],
    ['Rust', ...best(T + '/rs', [k])],
    ['Go', ...best(T + '/go', [k])],
    ['JavaScript', ...best('node', ['src/bench.js', k])],
    ['Python', ...best('python3', ['src/bench.py', k], 1)],
  ];
  console.log(K[k]);
  for (const [n, r, t] of rows) console.log(`  ${n.padEnd(11)} ${t.toFixed(1).padStart(9)} ms   result ${r}`);
  tests.push({ name: K[k], rows: rows.map(([n, , t]) => [n, +t.toFixed(1)]) });
}
const cpu = os.cpus()[0].model;
fs.writeFileSync(
  'results.json',
  JSON.stringify(
    {
      note: `Best of five runs on ${os.cpus().length} cores of an ${cpu.replace(/\(R\)/g, '')}. C with Clang -O3, ${v('rustc').split(' ').slice(0, 2).join(' ')}, ${v('go', ['version']).split(' ')[2]}, Node ${process.version}, ${v('python3')}. The Mandelbrot is one simple loop in every language; Curtain's par_map spreads it over both cores and the SIMD lanes by itself, which the others would need extra code or libraries for. Sorting uses the sort that comes with each language. Python ran part of the work and its time is scaled up, except for sorting, where its built-in sort is C.`,
      tests,
    },
    null,
    1,
  ),
);
