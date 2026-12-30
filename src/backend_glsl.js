// GPU backend: typed IR -> a WebGL2 (GLSL ES 3.00) fragment shader.
// The same `world`, `camera` and `sky` functions that run on the CPU run here.
import { T, heap, show } from './types.js';
import { Diag } from './diag.js';

const GT = {
  bool: 'bool',
  i32: 'int',
  u32: 'uint',
  f32: 'float',
  vec2: 'vec2',
  vec3: 'vec3',
  vec4: 'vec4',
  void: 'void',
  never: 'void',
};
// Prelude functions the GPU already has.
const NATIVE = new Set([
  'sin',
  'cos',
  'tan',
  'exp',
  'log',
  'log2',
  'tanh',
  'asin',
  'acos',
  'dot',
  'cross',
  'length',
  'distance',
  'reflect',
  'refract',
  'mix',
  'step',
  'smoothstep',
  'fract',
  'clamp',
  'sign',
]);

export function emitGLSL(prog, entry, constVal) {
  const names = new Map();
  const structs = [];
  let sid = 0;
  const out = [];
  const done = new Set(),
    busy = new Set();
  const globs = new Map();
  const bad = (msg, tok, hint) => {
    throw new Diag('E080', msg, tok, {
      hint:
        hint ||
        'this code is used by `world`, `camera` or `sky`, which run on the GPU; do it in `main` or another function instead',
    });
  };
  const ty = (t, tok) => {
    if (GT[t.k]) return GT[t.k];
    if (names.has(t)) return names.get(t);
    if (t.k !== 'struct' || heap(t))
      return bad(
        `the GPU can't use ${t.k === 'arr' ? 'lists that are built while running' : show(t)}`,
        tok,
        t === T.f64 || t === T.i64 ? 'use f32 and i32 in code that draws' : undefined,
      );
    const fs = t.fields.map((f, i) => `${ty(f.t, tok)} f${i};`).join(' ');
    const n = 'S' + ++sid;
    names.set(t, n);
    structs.push(`struct ${n} { ${fs || 'int none;'} };`);
    return n;
  };
  const clean = (s) =>
    s
      .replace(/[^A-Za-z0-9]+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '');
  const lname = (l) => `${clean(l.name) || 'v'}_${l.id}`;
  const fname = (f) => `${clean(f.name) || 'f'}_${f.id}`;
  const num = (v, t) => {
    if (t === T.bool) return v ? 'true' : 'false';
    if (t.flt) {
      if (v !== v) return 'uintBitsToFloat(0x7fc00000u)';
      if (!isFinite(v)) return v > 0 ? '1e38' : '(-1e38)';
      let s = String(v);
      if (!/[.e]/.test(s)) s += '.0';
      return v < 0 || Object.is(v, -0) ? `(${s})` : s;
    }
    if (t === T.u32) return `${v}u`;
    return v === -(2n ** 31n) ? '(-2147483647-1)' : v < 0n ? `(${v})` : `${v}`;
  };
  const zero = (t) =>
    t === T.bool
      ? 'false'
      : t.vec
        ? `${GT[t.k]}(0.0)`
        : t.flt
          ? '0.0'
          : t === T.u32
            ? '0u'
            : t.k === 'struct'
              ? `${ty(t)}(${t.fields.map((f) => zero(f.t)).join(', ') || '0'})`
              : '0';
  const lit = (v, t) =>
    t.vec
      ? `${GT[t.k]}(${v.map((x) => num(x, T.f32)).join(', ')})`
      : t.k === 'struct'
        ? `${ty(t)}(${t.fields.map((f, i) => lit(v[i], f.t)).join(', ') || '0'})`
        : num(t.int ? BigInt(v) : v, t);
  const glob = (g, tok) => {
    if (globs.has(g)) return globs.get(g);
    const n = 'g_' + lname(g);
    if (g.t === T.str || (g.t.k === 'arr' && heap(g.t.el)))
      bad(`the GPU can't read \`${g.name}\`, because it is ${show(g.t)}`, tok);
    const v = constVal(g);
    const r = { n, len: 0 };
    globs.set(g, r);
    if (g.t.k === 'arr') {
      r.len = v.length;
      if (v.length)
        structs.push(
          `const ${ty(g.t.el, tok)} ${n}[${v.length}] = ${ty(g.t.el, tok)}[${v.length}](${v.map((x) => lit(x, g.t.el)).join(', ')});`,
        );
    } else structs.push(`const ${ty(g.t, tok)} ${n} = ${lit(v, g.t)};`);
    return r;
  };
  const ex = (e, tok) => {
    const t = e.t;
    tok = e.tok || tok;
    const X = (x) => ex(x, tok);
    switch (e.op) {
      case 'const':
        return num(e.v, t);
      case 'loc':
        return lname(e.l);
      case 'glob':
        return glob(e.g, tok).n;
      case 'fld':
        {
          let r = e,
            path = [];
          while (r.op === 'fld') {
            path.unshift(r.i);
            r = r.e;
          }
          if (r.op === 'glob' && heap(r.t) && !heap(t))
            return lit(
              path.reduce((v, i) => v[i], constVal(r.g)),
              t,
            );
        }
        return `${X(e.e)}.f${e.i}`;
      case 'comp':
        return `${X(e.e)}.${e.sw.map((i) => 'xyzw'[i]).join('')}`;
      case 'idx': {
        if (e.a.op !== 'glob')
          bad(
            'the GPU can only read lists that are constants',
            tok,
            'declare the list with `const` at the top level',
          );
        const g = glob(e.a.g, tok);
        if (!g.len) return zero(t);
        return `${g.n}[clamp(${X(e.i)}, 0, ${g.len - 1})]`;
      }
      case 'mk':
        return `${ty(t, tok)}(${e.args.map((a, i) => (a ? X(a) : zero(t.fields[i].t))).join(', ') || '0'})`;
      case 'vec':
        return `${GT[t.k]}(${e.args.map(X).join(', ')})`;
      case 'bin': {
        const { o } = e;
        ty(t, tok);
        return `(${X(e.a)} ${o} ${X(e.b)})`;
      }
      case 'cmp':
        return `(${X(e.a)} ${e.o} ${X(e.b)})`;
      case 'and':
        return `(${X(e.a)} && ${X(e.b)})`;
      case 'or':
        return `(${X(e.a)} || ${X(e.b)})`;
      case 'not':
        return `(!${X(e.e)})`;
      case 'neg':
        return `(-${X(e.e)})`;
      case 'sel':
        return `(${X(e.c)} ? ${X(e.a)} : ${X(e.b)})`;
      case 'cast':
        return `${ty(t, tok)}(${X(e.e)})`;
      case 'call': {
        const d = e.f.decl;
        const as = e.args.map(X).join(', ');
        if (
          d?.std &&
          d.tok.file.includes('prelude') &&
          NATIVE.has(d.name) &&
          !e.args.some((a) => a.t.int && d.name !== 'clamp')
        )
          return `${d.name}(${as})`;
        if (d?.std && d.name === 'atan2') return `atan(${as})`;
        if (d?.std && d.name === 'atan') return `atan(${as})`;
        visit(e.f, tok);
        return `${fname(e.f)}(${as})`;
      }
      case 'intr': {
        const a = e.args.map(X);
        ty(t, tok);
        if (['sqrt', 'floor', 'ceil', 'trunc', 'abs', 'min', 'max'].includes(e.n) && t !== T.u32)
          return `${e.n}(${a.join(', ')})`;
        if (e.n === 'min' || e.n === 'max') return `${e.n}(${a.join(', ')})`;
        if (e.n === 'abs') return a[0];
        if (e.n === 'splat') return `${GT[t.k]}(${a[0]})`;
        if (e.n === 'bits') return `floatBitsToUint(${a[0]})`;
        if (e.n === 'from_bits') return `uintBitsToFloat(${a[0]})`;
        if (e.n === 'len' && e.args[0].op === 'glob') return String(glob(e.args[0].g, tok).len);
        return bad(
          `the GPU can't ${{ print: 'print', panic: 'stop the program (`panic`, `assert` or `unwrap`)', str_append: 'build text' }[e.n] || 'do this'}`,
          tok,
        );
      }
    }
    return bad(
      e.op === 'list' || e.op === 'clone' || e.op === 'parmap'
        ? "the GPU can't build lists"
        : e.op === 'str' || e.op === 'take'
          ? "the GPU can't use text"
          : `the GPU can't run this (${e.op})`,
      tok,
    );
  };
  const visit = (f, tok) => {
    if (done.has(f)) return;
    if (busy.has(f)) bad(`\`${f.name}\` calls itself, which GPUs can't do`, tok, 'use a loop instead');
    busy.add(f);
    const o = [];
    const at = f.decl?.at || tok;
    const st = (b, ind) => {
      const p = '  '.repeat(ind);
      for (const s of b) {
        const at = s.tok || f.decl?.at || tok;
        switch (s.op) {
          case 'let':
            o.push(`${p}${lname(s.l)} = ${ex(s.e, at)};`);
            break;
          case 'set':
            o.push(`${p}${ex(s.p, at)} = ${ex(s.e, at)};`);
            break;
          case 'ex':
            o.push(`${p}${ex(s.e, at)};`);
            break;
          case 'if':
            o.push(`${p}if (${ex(s.c, at)}) {`);
            st(s.a, ind + 1);
            if (s.b?.length) {
              o.push(`${p}} else {`);
              st(s.b, ind + 1);
            }
            o.push(`${p}}`);
            break;
          case 'loop':
            o.push(`${p}for (;;) {`);
            st(s.body, ind + 1);
            o.push(`${p}}`);
            break;
          case 'for':
            o.push(
              `${p}for (int k_${s.l.id} = ${ex(s.a, at)}; k_${s.l.id} ${s.incl ? '<=' : '<'} ${ex(s.b, at)}; k_${s.l.id}++) {`,
              `${p}  ${lname(s.l)} = ${s.l.t === T.i32 ? '' : ty(s.l.t, at)}(k_${s.l.id});`,
            );
            st(s.body, ind + 1);
            o.push(`${p}}`);
            break;
          case 'blk':
            st(s.body, ind);
            break;
          case 'br':
            o.push(`${p}break;`);
            break;
          case 'cont':
            o.push(`${p}continue;`);
            break;
          case 'ret':
            o.push(s.e ? `${p}return ${ex(s.e, at)};` : `${p}return;`);
            break;
          default:
            bad("the GPU can't use lists or text", at);
        }
      }
    };
    const ps = new Set(f.params);
    st(f.body, 1);
    const ls = f.locals
      .filter((l) => !ps.has(l) && l.t !== T.void && l.t !== T.never)
      .map((l) => `  ${ty(l.t, at)} ${lname(l)};`);
    const sig = `${ty(f.ret, at)} ${fname(f)}(${f.params.map((p) => `${p.mode === 'mut' ? 'inout ' : ''}${ty(p.t, p.at || at)} ${lname(p)}`).join(', ')})`;
    const last = f.body[f.body.length - 1];
    out.push(
      `${sig} {\n${[...ls, ...o].join('\n')}${f.ret !== T.void && last?.op !== 'ret' ? `\n  return ${zero(f.ret)};` : ''}\n}`,
    );
    busy.delete(f);
    done.add(f);
  };
  visit(entry, entry.decl?.at);
  return { code: [...structs, ...out].join('\n'), entry: fname(entry) };
}

export const wrapShader = (g) => `#version 300 es
precision highp float; precision highp int;
uniform vec2 uRes; uniform vec2 uOffset; uniform float uTime; uniform int uSample; uniform int uMode; uniform sampler2D uPrev;
out vec4 color;
${g.code}
void main() {
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec3 c = ${g.entry}(px, uRes, uTime, uSample, uMode);
  if (uMode == 1 && uSample > 0) { vec4 p = texelFetch(uPrev, ivec2(gl_FragCoord.xy), 0); c = mix(p.rgb, c, 1.0 / float(uSample + 1)); }
  color = vec4(c, 1.0);
}`;
