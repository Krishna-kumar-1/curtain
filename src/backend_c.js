// C backend: typed IR -> one portable C file (GCC or Clang).
// `opt.runtime` holds the text of runtime/curtain.h and runtime/simd.h, so this file needs no file access.
import { T, heap } from './types.js';
import { Diag, lineCol } from './diag.js';
import { wide } from './backend_simd.js';
import { hints } from './passes.js';

const CT = {
  bool: 'bool',
  i32: 'int32_t',
  i64: 'int64_t',
  u8: 'uint8_t',
  u32: 'uint32_t',
  u64: 'uint64_t',
  f32: 'float',
  f64: 'double',
  vec2: 'vec2',
  vec3: 'vec3',
  vec4: 'vec4',
  str: 'str',
  void: 'void',
  never: 'void',
};
const OPN = { '+': 'add', '-': 'sub', '*': 'mul', '/': 'div', '%': 'rem' };
const XYZW = 'xyzw';

export function emitC(prog, opt = {}) {
  const checked = !opt.release;
  const out = [];
  const decls = [];
  const helpers = [];
  const names = new Map();
  const swz = new Set();
  let tid = 0;
  const pars = [];
  const blobs = [];
  const files = prog.ck.files;
  const at = (tok) => {
    if (!tok || !files.has(tok.file)) return '"?"';
    const { line, col } = lineCol(files.get(tok.file), tok.pos);
    return JSON.stringify(`${tok.file}:${line}:${col}`);
  };

  // ---- types ----
  const ty = (t) => {
    if (CT[t.k]) return CT[t.k];
    let n = names.get(t);
    if (n) return n;
    if (t.k === 'arr' && t.el === T.u8) return 'A_u8';
    n = (t.k === 'arr' ? 'A' : 'S') + ++tid;
    names.set(t, n);
    if (t.k === 'arr') ty(t.el);
    else t.fields.forEach((f) => ty(f.t));
    return n;
  };
  const aname = (t) => (t === T.str ? 'A_u8' : ty(t));
  const typeDefs = () => {
    const ts = [...names.keys()];
    const o = [];
    const done = new Set();
    for (const t of ts) if (t.k === 'struct') o.push(`typedef struct ${names.get(t)} ${names.get(t)};`);
    for (const t of ts)
      if (t.k === 'arr') o.push(`typedef struct { ${ty(t.el)}* p; int32_t len, cap; } ${names.get(t)};`);
    const def = (t) => {
      if (done.has(t) || t.k !== 'struct') return;
      done.add(t);
      t.fields.forEach((f) => def(f.t));
      o.push(
        `struct ${names.get(t)} { ${t.fields.map((f, i) => `${ty(f.t)} f${i};`).join(' ') || 'char none;'} };`,
      );
    };
    ts.forEach(def);
    for (const t of ts) if (t.k === 'arr') o.push(`ARR(${names.get(t)}, ${ty(t.el)})`);
    // Copying and freeing for every type that owns memory.
    const ht = ts.filter(heap);
    const sig = (t) => {
      const n = names.get(t);
      return [`static void drop_${n}(${n}* v)`, `static ${n} clone_${n}(${n} v)`];
    };
    for (const t of ht)
      o.push(
        sig(t)
          .map((s) => s + ' __attribute__((unused));')
          .join(' '),
      );
    o.push(
      'INL void drop_A_u8(A_u8* v) { A_u8_free(v); } INL A_u8 clone_A_u8(A_u8 v) { return A_u8_dup(v); }',
    );
    const nm = (t) => (t === T.str || t.el === T.u8 ? 'A_u8' : names.get(t));
    for (const t of ht) {
      const n = names.get(t);
      const [d, c] = sig(t);
      if (t.k === 'arr') {
        if (heap(t.el)) {
          o.push(
            `${d} { if (v->cap) for (int32_t i = 0; i < v->len; i++) drop_${nm(t.el)}(v->p + i); ${n}_free(v); }`,
          );
          o.push(
            `${c} { ${n} r = {0}; ${n}_reserve(&r, v.len); for (int32_t i = 0; i < v.len; i++) r.p[i] = clone_${nm(t.el)}(v.p[i]); r.len = v.len; return r; }`,
          );
        } else {
          o.push(`${d} { ${n}_free(v); }`);
          o.push(`${c} { return ${n}_dup(v); }`);
        }
      } else {
        const hs = t.fields.map((f, i) => [f, i]).filter(([f]) => heap(f.t));
        o.push(`${d} { ${hs.map(([f, i]) => `drop_${nm(f.t)}(&v->f${i});`).join(' ')} }`);
        o.push(`${c} { ${hs.map(([f, i]) => `v.f${i} = clone_${nm(f.t)}(v.f${i});`).join(' ')} return v; }`);
      }
    }
    for (const t of [...ht, null]) {
      const n = t ? names.get(t) : 'A_u8';
      o.push(`INL ${n} take_${n}(${n}* p) { ${n} v = *p; memset(p, 0, sizeof *p); return v; }`);
    }
    return o;
  };
  const hn = (t) => (t === T.str || t.el === T.u8 ? 'A_u8' : ty(t));

  // ---- expressions ----
  const num = (v, t) => {
    if (t === T.bool) return v ? 'true' : 'false';
    if (t.flt) {
      if (v !== v) return 'NAN';
      if (!isFinite(v)) return v > 0 ? 'INFINITY' : '(-INFINITY)';
      let s = String(v);
      if (!/[.e]/.test(s)) s += '.0';
      if (Object.is(v, -0)) s = '-0.0';
      s += t === T.f32 ? 'f' : '';
      return s[0] === '-' ? `(${s})` : s;
    }
    if (t === T.i64)
      return v === -(2n ** 63n)
        ? '(-INT64_C(9223372036854775807)-1)'
        : v < 0n
          ? `(-INT64_C(${-v}))`
          : `INT64_C(${v})`;
    if (t === T.i32) return v === -(2n ** 31n) ? '(-2147483647-1)' : v < 0n ? `(${v})` : String(v);
    return t === T.u64 ? `UINT64_C(${v})` : t === T.u32 ? `${v}u` : `${v}`;
  };
  const cstr = (s) => {
    const b = new TextEncoder().encode(s);
    let r = '"';
    let hex = false;
    for (const c of b) {
      if (c === 34 || c === 92) {
        r += '\\' + String.fromCharCode(c);
        hex = false;
      } else if (c === 63) {
        r += '\\?';
        hex = false;
      } else if (c >= 32 && c < 127) {
        if (hex && /[0-9a-fA-F]/.test(String.fromCharCode(c))) r += '""';
        r += String.fromCharCode(c);
        hex = false;
      } else {
        r += '\\' + c.toString(8).padStart(3, '0');
        hex = false;
      }
    }
    return `S(${r}", ${b.length})`;
  };
  const lname = (l) => `${l.name.replace(/[^A-Za-z0-9_]/g, '_')}_${l.id}`;
  const isRef = (l) => l.param && l.mode === 'mut';
  const place = (e) => ex(e);
  const addr = (e) => (e.op === 'loc' && isRef(e.l) ? lname(e.l) : `&${place(e)}`);
  const zero = (t) => (t.num || t === T.bool ? '0' : '{0}');
  const fnName = (f) => `${f.name.replace(/[^A-Za-z0-9_]/g, '_')}_${f.id}`;
  const callArgs = (f, args) => args.map((a, i) => (f.params[i].mode === 'mut' ? addr(a) : ex(a))).join(', ');
  const ex = (e) => {
    const t = e.t;
    switch (e.op) {
      case 'const':
        return num(e.v, t);
      case 'str':
        return cstr(e.v);
      case 'blob': {
        let i = blobs.findIndex((b) => b.data === e.data);
        if (i < 0) i = blobs.push({ data: e.data }) - 1;
        return `(${ty(t)}){(${ty(t.el)}*)(void*)blob_${i}, ${e.data.length}, 0}`;
      }
      case 'loc':
        return isRef(e.l) ? `(*${lname(e.l)})` : lname(e.l);
      case 'glob':
        return 'g_' + lname(e.g);
      case 'fld':
        return `${ex(e.e)}.f${e.i}`;
      case 'comp':
        if (e.sw.length === 1) return `${ex(e.e)}.${XYZW[e.sw[0]]}`;
        swz.add(`${e.e.t.vec}_${e.sw.join('')}`);
        return `sw${e.e.t.vec}_${e.sw.join('')}(${ex(e.e)})`;
      case 'idx':
        return e.safe
          ? `${ex(e.a)}.p[${ex(e.i)}]`
          : `(*${aname(e.a.t)}_at(${ex(e.a)}, ${ex(e.i)}, ${at(e.tok)}))`;
      case 'mk':
        return `(${ty(t)}){${e.args.map((a, i) => (a ? ex(a) : zero(t.fields[i].t))).join(', ') || '0'}}`;
      case 'vec':
        return `(${ty(t)}){${e.args.map(ex).join(', ')}}`;
      case 'list':
        if (!e.els.length) return `(${ty(t)}){0}`;
        return `${aname(t)}_from((${ty(t.el)}[]){${e.els.map(ex).join(', ')}}, ${e.els.length})`;
      case 'bin':
        return bin(e);
      case 'cmp':
        return `(${ex(e.a)} ${e.o} ${ex(e.b)})`;
      case 'and':
        return `(${ex(e.a)} && ${ex(e.b)})`;
      case 'or':
        return `(${ex(e.a)} || ${ex(e.b)})`;
      case 'not':
        return `(!${ex(e.e)})`;
      case 'neg':
        if (t.vec) return `v${t.vec}_neg(${ex(e.e)})`;
        if (t.int) return checked ? `sub_${t.k}(0, ${ex(e.e)}, ${at(e.tok)})` : `(${ty(t)})(0 - ${ex(e.e)})`;
        return `(-${ex(e.e)})`;
      case 'sel':
        return `(${ex(e.c)} ? ${ex(e.a)} : ${ex(e.b)})`;
      case 'cast':
        return e.e.t.flt && t.int ? `f2${t.k}(${ex(e.e)})` : `((${ty(t)})${ex(e.e)})`;
      case 'clone':
        return `clone_${hn(t)}(${ex(e.e)})`;
      case 'take':
        return `take_${hn(t)}(${addr(e.e)})`;
      case 'retag':
        return ex(e.e);
      case 'call':
        return `${fnName(e.f)}(${callArgs(e.f, e.args)})`;
      case 'intr':
        return intr(e);
      case 'parmap':
        return parmap(e);
    }
    throw new Error('C: ' + e.op);
  };
  const bin = (e) => {
    const { o, t } = e;
    if (t.vec) {
      const n = t.vec;
      const s = (x) => (x.t.vec ? ex(x) : `v${n}_splat(${ex(x)})`);
      return `v${n}_${OPN[o]}(${s(e.a)}, ${s(e.b)})`;
    }
    const a = ex(e.a),
      b = ex(e.b);
    if (t.flt) return `(${a} ${o} ${b})`;
    if (o === '/' || o === '%')
      return e.b.op === 'const' && e.b.v > 0n
        ? `(${a} ${o} ${b})`
        : `${OPN[o]}_${t.k}(${a}, ${b}, ${at(e.tok)})`;
    if (o === '<<' || o === '>>') {
      const m = t.bits - 1;
      return o === '<<' && t.signed
        ? `((${ty(t)})((${ty(t).replace('int', 'uint')})${a} << (${b} & ${m})))`
        : `((${ty(t)})(${a} ${o} (${b} & ${m})))`;
    }
    if (checked && t.signed && OPN[o]) return `${OPN[o]}_${t.k}(${a}, ${b}, ${at(e.tok)})`;
    return t.bits < 32 ? `((${ty(t)})(${a} ${o} ${b}))` : `(${a} ${o} ${b})`;
  };
  const F1 = { sqrt: 'sqrt', floor: 'floor', ceil: 'ceil', trunc: 'trunc', abs: 'fabs' };
  const intr = (e) => {
    const a = e.args,
      t = e.t,
      n = e.n;
    if (F1[n]) {
      if (t.vec) return `v${t.vec}_${n}(${ex(a[0])})`;
      if (t.int)
        return `(${ex({ op: 'cmp', o: '<', a: a[0], b: { op: 'const', v: 0n, t }, t: T.bool })} ? (${ty(t)})(0 - ${ex(a[0])}) : ${ex(a[0])})`;
      return `${F1[n]}${t === T.f32 ? 'f' : ''}(${ex(a[0])})`;
    }
    if (n === 'min' || n === 'max')
      return t.vec ? `v${t.vec}_${n}(${a.map(ex).join(', ')})` : `${n}_${t.k}(${a.map(ex).join(', ')})`;
    switch (n) {
      case 'm64':
        return `${e.fn}(${a.map(ex).join(', ')})`;
      case 'splat':
        return `v${t.vec}_splat(${ex(a[0])})`;
      case 'bits':
        return `f_bits(${ex(a[0])})`;
      case 'from_bits':
        return `f_from(${ex(a[0])})`;
      case 'len':
        return `${ex(a[0])}.len`;
      case 'push':
      case 'reserve':
        return `${aname(a[0].t)}_${n}(${addr(a[0])}, ${ex(a[1])})`;
      case 'pop':
        return `${aname(a[0].t)}_pop(${addr(a[0])}, ${at(e.tok)})`;
      case 'swap':
        return `${aname(a[0].t)}_swap(${addr(a[0])}, ${ex(a[1])}, ${ex(a[2])}, ${at(e.tok)})`;
      case 'clear':
        return `(void)(${ex(a[0])}.cap ? (${ex(a[0])}.len = 0) : (${aname(a[0].t)}_free(${addr(a[0])}), 0))`;
      case 'fill':
        return `${aname(t)}_fill(${ex(a[0])}, ${ex(a[1])}, ${at(e.tok)})`;
      case 'slice':
        return `${aname(t)}_slice(${ex(a[0])}, ${ex(a[1])}, ${ex(a[2])}, ${at(e.tok)})`;
      case 'str_append':
        return `str_add(${addr(a[0])}, ${ex(a[1])})`;
      case 'str_eq':
      case 'str_cmp':
        return `${n}(${ex(a[0])}, ${ex(a[1])})`;
      case 'fmt_int':
      case 'fmt_uint':
        return `${n}(${addr(a[0])}, ${ex(a[1])})`;
      case 'fmt_f32':
        return `fmt_flt(${addr(a[0])}, ${ex(a[1])}, 1)`;
      case 'fmt_f64':
        return `fmt_flt(${addr(a[0])}, ${ex(a[1])}, 0)`;
      case 'fmt_fix':
        return `fmt_fix(${addr(a[0])}, ${ex(a[1])}, ${ex(a[2])})`;
      case 'print':
        return `io_print(${ex(a[0])}, stdout)`;
      case 'eprint':
        return `(fflush(stdout), io_print(${ex(a[0])}, stderr))`;
      case 'out':
        return `io_print(${ex(a[0])}, stdout)`;
      case 'panic':
        return `panic_str(${ex(a[0])}, ${at(e.tok)})`;
      case 'now':
        return 'io_now()';
      case 'unix':
        return 'io_unix()';
      case 'zone':
        return 'io_zone()';
      case 'str2f':
        return `str2f(${ex(a[0])})`;
      case 'read_file':
        return `read_file(${ex(a[0])}, ${addr(a[1])})`;
      case 'write_file':
        return `write_file(${ex(a[0])}, ${ex(a[1])})`;
      case 'read_line':
        return `read_line(${addr(a[0])})`;
      case 'arg_count':
        return 'arg_count()';
      case 'arg':
        return `arg_get(${ex(a[0])}, ${addr(a[1])})`;
    }
    throw new Error('C intrinsic ' + n);
  };
  const parmap = (e) => {
    const id = pars.length + 1;
    const f = e.f;
    const caps = f.params.slice(0, -1);
    const A = aname(e.t);
    const R = ty(e.t.el);
    let w = null;
    if (opt.simd !== false) {
      try {
        w = wide(prog, f, W);
      } catch (x) {
        if (!(x instanceof Diag)) throw x;
        (prog.notes ||= []).push(x.message);
      }
    }
    const env = `struct par_env${id} { ${caps.map((p, i) => `${ty(p.t)} c${i};`).join(' ')} ${R}* out; }`;
    const args = caps.map((_, i) => `e->c${i}`);
    let body = `int32_t i = lo;`;
    if (w) body += ` for (; i + LANES <= hi; i += LANES) ${w.store(args, 'i', 'e->out')}`;
    body += ` for (; i < hi; i++) e->out[i] = ${fnName(f)}(${[...args, 'i'].join(', ')});`;
    pars.push(
      `${env};\nstatic void par_body${id}(void* v, int32_t lo, int32_t hi) { struct par_env${id}* e = (struct par_env${id}*)v; ${body} }\nNOINL ${A} par_map${id}(int32_t n${caps.map((p, i) => `, ${ty(p.t)} c${i}`).join('')}, const char* at) { ${A} r = {0}; if (n < 0) panic_c("a list can't have a negative size", at); if (!n) return r; ${A}_grow(&r, n); r.len = n; struct par_env${id} e = {${[...caps.map((_, i) => `c${i}`), 'r.p'].join(', ')}}; par_run(par_body${id}, &e, n); return r; }`,
    );
    protos.push(
      `NOINL ${A} par_map${id}(int32_t n${caps.map((p) => `, ${ty(p.t)}`).join('')}, const char* at);`,
    );
    return `par_map${id}(${[ex(e.n), ...e.args.map(ex)].join(', ')}, ${at(e.tok)})`;
  };
  const W = {
    simdRuntime: opt.runtime.simd,
    ty,
    num,
    lname,
    fnName,
    done: new Map(),
    code: [],
    types: new Map(),
    vtypes: [],
    at,
    swz: new Set(),
  };

  // ---- statements ----
  const st = (b, ind) => {
    for (const s of b) {
      const p = '  '.repeat(ind);
      switch (s.op) {
        case 'let':
          out.push(`${p}${lname(s.l)} = ${ex(s.e)};`);
          break;
        case 'set':
          out.push(`${p}${place(s.p)} = ${ex(s.e)};`);
          break;
        case 'ex':
          out.push(`${p}${ex(s.e)};`);
          break;
        case 'if':
          out.push(`${p}if (${ex(s.c)}) {`);
          st(s.a, ind + 1);
          if (s.b?.length) {
            out.push(`${p}} else {`);
            st(s.b, ind + 1);
          }
          out.push(`${p}}`);
          break;
        case 'loop':
          out.push(`${p}for (;;) {`);
          st(s.body, ind + 1);
          out.push(`${p}}`);
          break;
        case 'for': {
          const l = lname(s.l);
          out.push(`${p}for (${l} = ${ex(s.a)}; ${l} ${s.incl ? '<=' : '<'} ${ex(s.b)}; ${l}++) {`);
          st(s.body, ind + 1);
          out.push(`${p}}`);
          break;
        }
        case 'blk':
          out.push(`${p}{`);
          st(s.body, ind + 1);
          out.push(`${p}}`);
          break;
        case 'br':
          out.push(`${p}break;`);
          break;
        case 'cont':
          out.push(`${p}continue;`);
          break;
        case 'ret':
          out.push(s.e ? `${p}return ${ex(s.e)};` : `${p}return;`);
          break;
        case 'drop':
          out.push(`${p}drop_${hn(s.l.t)}(&${lname(s.l)});`);
          break;
        case 'dropp':
          out.push(`${p}drop_${hn(s.p.t)}(${addr(s.p)});`);
          break;
        default:
          throw new Error('C stmt ' + s.op);
      }
    }
  };
  const protos = [];
  const sig = (f) =>
    `${ty(f.ret)} ${fnName(f)}(${f.params.map((p) => `${ty(p.t)}${p.mode === 'mut' ? '*' : ''} ${lname(p)}`).join(', ') || 'void'})`;
  for (const f of prog.fns) {
    const h = checked ? {} : hints(f);
    protos.push(
      `static inline ${sig(f)} __attribute__((unused${h.pure ? ', pure' : ''}${h.inline && f.decl?.std ? ', always_inline' : ''}));`,
    );
    out.push(`static ${sig(f)} {`);
    if (checked && f.decl && !f.decl.std && !f.isConst) out.push(`  FRAME(${JSON.stringify(f.name)});`);
    const ps = new Set(f.params);
    for (const l of f.locals)
      if (!ps.has(l) && l.t !== T.void && l.t !== T.never && l.t !== T.err)
        out.push(`  ${ty(l.t)} ${lname(l)}${heap(l.t) ? ' = {0}' : ''};`);
    st(f.body, 1);
    if (f.ret !== T.void && f.ret !== T.never) out.push('  __builtin_unreachable();');
    out.push('}');
  }
  const gdecl = prog.globals.map((g) => `static ${ty(g.t)} g_${lname(g)};`);
  const main = [
    `int main(int argc, char** argv) {`,
    `  g_argc = argc; g_argv = argv;`,
    `#ifdef _WIN32`,
    `  _setmode(_fileno(stdout), _O_BINARY);`,
    `#endif`,
    `  static char obuf[1 << 16]; setvbuf(stdout, obuf, _IOFBF, sizeof obuf);`,
    ...prog.globals.map((g) => `  g_${lname(g)} = ${fnName(g.init)}();`),
    ...prog.roots.map((r) => `  ${fnName(r)}();`),
    '  fflush(stdout); return 0;',
    '}',
  ];
  // With `opt.saveBlob` the data stays in a file of its own, which compiles much faster.
  const blobText = blobs.map(({ data }, i) => {
    const b = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (opt.saveBlob) return `BLOB(blob_${i}, ${JSON.stringify(opt.saveBlob(b))})`;
    return `static const uint32_t blob_${i}[] = {${[...new Uint32Array(b.buffer, b.byteOffset, b.length >> 2)].map((x) => '0x' + x.toString(16)).join(',')}};`;
  });
  const td = typeDefs();
  const sw = [...swz].map((k) => {
    const [n, s] = k.split('_');
    return `INL vec${s.length} sw${n}_${s}(vec${n} v) { return (vec${s.length}){${[...s].map((c) => 'v.' + XYZW[c]).join(', ')}}; }`;
  });
  const files_ = [
    `#define CHECKED ${checked ? 1 : 0}`,
    W.code.length ? '#define WIDE 1' : '',
    opt.runtime.core,
    ...blobText,
    ...td,
    ...sw,
    ...gdecl,
    ...W.vtypes,
    ...protos,
    ...W.code,
    ...out,
    ...pars,
    ...main,
  ];
  return files_.join('\n') + '\n';
}
