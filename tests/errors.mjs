// Each mistake must give exactly one error, with the right code, on the right line.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as C from '../src/index.js';
import { compileWeb } from '../src/web.js';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = (p) => {
  const f = path.join(root, 'std', p + '.ctn');
  return fs.existsSync(f) ? { file: `std/${p}.ctn`, src: fs.readFileSync(f, 'utf8'), std: true } : null;
};
const M = (b) => `fn main() {\n${b}\n}`;
const P = 'struct P { x: f32, tags: [str] = [] }\n';
const CASES = [
  ['typo in a variable', M('  let count = 1\n  print(cuont)'), 'E100', 3, 'count'],
  ['typo in a function', 'fn area() -> i32 = 1\n' + M('  print(aera())'), 'E100', 3, 'area'],
  ['typo in a field', P + M('  let p = P(1.0)\n  print(p.tgas)'), 'E063', 4, 'tags'],
  ['typo in a type', 'fn f(a: vce3) { print(a) }\n' + M('  print(1)'), 'E032', 1, 'vec3'],
  ['typo in a keyword', 'fn f() -> i32 {\n  retrun 1\n}\n' + M('  print(f())'), 'E010', 2, 'return'],
  [
    'type used in many places',
    'struct Q { a: Nope }\nfn f(q: Q) -> i32 = 1\nfn g(q: Q) -> i32 = f(q)\n' + M('  print(1)'),
    'E032',
    1,
  ],
  ['bad initial value, used later', M('  let a = missing\n  let b = a + 1\n  print(a, b)'), 'E100', 2],
  ['int and float', M('  let i = 3\n  print(i * 1.5)'), 'E102', 3],
  ['wrong argument', 'fn f(a: f32) -> f32 = a\n' + M('  let n = 2\n  print(f(n))'), 'E101', 4, 'f32(n)'],
  ['text plus number', M('  let n = 2\n  print("a" + n)'), 'E102', 3],
  ['changing let', M('  let a = 1\n  a = 2\n  print(a)'), 'E040', 3, 'var'],
  ['changing a parameter', P + 'fn f(p: P) { p.x = 1.0 }\n' + M('  f(P(1.0))'), 'E040', 2, 'mut p'],
  ['changing while looping', M('  var xs = [1]\n  for x in xs { xs.push(x) }'), 'E041', 3],
  [
    'changing inside match',
    M('  var o = Some([1])\n  match o { Some(v) => { o = None\n    print(v) }\n    None => { } }'),
    'E041',
    3,
  ],
  [
    'used and changed in one call',
    'fn f(mut a: [i32], b: [i32]) { a.push(b[0]) }\n' + M('  var x = [1]\n  f(mut x, x)'),
    'E041',
    4,
  ],
  ['missing mut', 'fn f(mut a: i32) { a += 1 }\n' + M('  var x = 1\n  f(x)\n  print(x)'), 'E067', 4, 'mut x'],
  [
    'missing case',
    'enum E { A, B, C }\nfn f(e: E) -> i32 = match e { A => 1\n  B => 2 }\n' + M('  print(f(C))'),
    'E049',
    2,
    'missing case',
  ],
  [
    'missing return',
    'fn f(a: i32) -> i32 {\n  if a > 1 { return 2 }\n}\n' + M('  print(f(1))'),
    'E044',
    2,
    'else',
  ],
  ['no value for none', M('  let x = None\n  print(1)'), 'E061', 2],
  ['optional not handled', M('  let x: i32 = [1].first()\n  print(x)'), 'E101', 2, '??'],
  ['condition is a number', M('  let n = 1\n  if n { print(n) }'), 'E045', 3],
  ['unused value', M('  let a = 1\n  a == 2'), 'E050', 3],
  ['missing bracket', 'fn f(a: i32 -> i32 = a\n' + M('  print(f(1))'), 'E010', 1],
  ['unclosed text', M('  print("hi)\n  print(1)'), 'E005', 2],
  ['too few arguments', 'fn f(a: i32, b: i32) -> i32 = a + b\n' + M('  print(f(1))'), 'E065', 3],
  ['missing field', P + M('  print(P())'), 'E066', 3],
  ['declared twice', 'fn a() { }\nfn a() { }\n' + M('  a()'), 'E021', 2],
  ['infinite struct', 'struct N { next: N }\n' + M('  print(1)'), 'E034', 1],
  ['global variable', 'var x = 1\n' + M('  print(1)'), 'E022', 1],
  [
    'changing outside par_map',
    M('  var s = 0\n  let a = par_map(9, |i| { s += i\n    i })\n  print(a.len(), s)'),
    'E069',
    3,
  ],
  ['print in par_map', M('  let a = par_map(9, |i| { print(i)\n    i })\n  print(a.len())'), 'E069', 2],
  ['too big for u8', M('  let b: u8 = 300\n  print(b)'), 'E057', 2],
  ['divide by zero', M('  print(1 / 0)'), 'E058', 2],
  ['forgot use', M('  print(sphere(vec3(1), 1.0))'), 'E100', 2, 'use film'],
  ['two separate mistakes', M('  let a: i32 = 1.5\n  let b = zzz\n  print(a, b)'), ['E101', 'E100'], [2, 3]],
  [
    'mistakes in two functions',
    'fn f() -> i32 = "x"\nfn g() -> str = 1\n' + M('  print(f(), g())'),
    ['E101', 'E101'],
    [1, 2],
  ],
];
const FILM = 'use film\nfilm "x" { size: 64x64 }\nfn camera(t: f32) -> Camera = orbit()\n';
const GPU = [
  [
    'text on the GPU',
    FILM + 'fn world(p: vec3, t: f32) -> Surf {\n  print("hi")\n  sphere(p, 1.0).paint(vec3(1))\n}',
    'E080',
    5,
  ],
  [
    'recursion on the GPU',
    FILM +
      'fn f(n: i32) -> f32 = if n < 1 { 1.0 } else { f(n - 1) }\nfn world(p: vec3, t: f32) -> Surf = sphere(p, f(3)).paint(vec3(1))',
    'E080',
    4,
  ],
  ['no world', FILM, 'E038', 2],
];
let bad = 0;
const run = (l, go) => {
  for (const [name, src, code, line, hint] of l) {
    const r = go(src);
    const codes = [].concat(code),
      lines = [].concat(line);
    const es = r.errors || [];
    const ok =
      es.length === codes.length &&
      es.every((e, i) => e.code === codes[i] && e.line === lines[i] && e.file === 't.ctn') &&
      (!hint || (es[0].hint || '').includes(hint) || (es[0].fix?.text || '').includes(hint));
    if (!ok) {
      bad++;
      console.log(
        `FAIL ${name}: wanted ${codes} on ${lines}${hint ? ` with "${hint}"` : ''}, got\n${es.map((e) => C.render(e, false)).join('\n') || '  no error'}`,
      );
    }
  }
};
run(CASES, (s) => C.check('t.ctn', s, load));
run(GPU, (s) => compileWeb('t.ctn', s, load));
const n = CASES.length + GPU.length;
console.log(`${n - bad} of ${n} mistakes give exactly the right error`);
// Suggested fixes must lead to code that compiles.
let fx = 0,
  good = 0;
for (const [name, src] of CASES) {
  let s = src;
  let r = C.check('t.ctn', s, load);
  if (!r.errors.length || !r.errors.every((e) => e.fix)) continue;
  fx++;
  for (let k = 0; k < 5 && r.errors.length; k++) {
    const f = r.errors.find((e) => e.fix)?.fix;
    if (!f) break;
    s = s.slice(0, f.pos) + f.text + s.slice(f.end);
    r = C.check('t.ctn', s, load);
  }
  if (r.ok) good++;
  else {
    bad++;
    console.log(`FAIL fix for ${name}:\n${s}\n${r.errors.map((e) => e.message)}`);
  }
}
console.log(`${good} of ${fx} suggested fixes compile`);
process.exit(bad ? 1 : 0);
