// The compiler as a library: used by the command line, the tests and the playground.
import { Checker, sigText } from './check.js';
import { emitC } from './backend_c.js';
import { emitWasm } from './backend_wasm.js';
import { emitGLSL, wrapShader, Words } from './backend_glsl.js';
import { load as loadWasm, Panic } from './wasm_host.js';
import { describe, render, Diag, lineCol } from './diag.js';
import { lex } from './lexer.js';
import { T, heap } from './types.js';
import { BRAND } from './brand.js';
export {
  emitC,
  emitWasm,
  emitGLSL,
  wrapShader,
  loadWasm,
  Panic,
  describe,
  render,
  Diag,
  lineCol,
  BRAND,
  sigText,
};

// Check a program. `load(path, from)` finds modules. Returns errors as plain objects.
export function check(file, src, load, mode = { all: true }, extra = null) {
  const ck = new Checker(load);
  ck.elsewhere = (name) => {
    for (const m of ['film', 'ai', 'app']) {
      if (ck.files.has(`std/${m}.ctn`)) continue;
      const s = load(m)?.src;
      if (s && new RegExp(`^(fn|struct) ${name}\\b`, 'm').test(s)) return m;
    }
    return null;
  };
  let prog = null;
  const own = ck.add(file, src);
  if (extra) extra(ck);
  if (ck.files.has('std/film.ctn') && ck.fns.has('__march') && !ck.errors.length)
    for (const [n, sig] of [
      ['camera', 'fn camera(t: f32) -> Camera = orbit()'],
      ['world', 'fn world(p: vec3, t: f32) -> Surf = sphere(p, 1.0).paint(vec3(0.8))'],
    ])
      if (!ck.fns.has(n))
        ck.errors.push(
          new Diag('E038', `a film needs a \`${n}\` function`, own.find((d) => d.film)?.tok || own[0]?.tok, {
            hint: `add \`${sig}\``,
          }),
        );
  if (ck.files.size) prog = ck.run(ck.errors.length ? { all: true } : mode);
  const seen = new Set();
  const list = (ds) =>
    ds
      .map((d) => describe(d, ck.files))
      .filter((d) => {
        const k = d.code + d.file + d.line + ':' + d.col + d.message;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
  for (const e of ck.errors)
    if (e.code === 'E038' && !e.tok) {
      e.tok = own[0]?.tok;
      const k = ck.fns.get('app')?.some((d) => !d.std) ? 'app' : own.some((d) => d.film) ? 'film' : null;
      if (k) {
        e.message =
          k === 'app'
            ? 'this is an app, not a command-line program'
            : 'this is a film, not a command-line program';
        e.hint =
          k === 'app'
            ? `build it with \`--target web\`, or just run it: \`${BRAND.cmd} ${file}\``
            : `render it with \`${BRAND.cmd} film ${file}\`, or build it with \`--target web\``;
      }
    }
  ck.errors.sort((a, b) => (a.tok && b.tok && a.tok.file === b.tok.file ? a.tok.pos - b.tok.pos : 0));
  const errors = list(ck.errors);
  return { ck, prog, errors, warnings: errors.length ? [] : list(ck.warnings), ok: !!prog };
}

// Run constants through WebAssembly so the GPU can have their finished values.
export function constReader(prog) {
  const gs = prog.globals;
  let mem, inst, w;
  const read = (t, take) => {
    if (t === T.str || t.k === 'arr') {
      const p = take('i32'),
        n = take('i32');
      take('i32');
      const el = t.el || T.u8;
      if (el === T.f32 || el === T.u32 || el === T.i32)
        return new { f32: Float32Array, u32: Uint32Array, i32: Int32Array }[el.k](
          mem.buffer.slice(p, p + n * 4),
        );
      const out = [];
      const L = layout(el);
      for (let i = 0; i < n; i++) {
        let k = 0;
        const dv = new DataView(mem.buffer);
        out.push(
          read(el, () => {
            const l = L.ls[k++];
            const a = p + i * L.size + l.off;
            return l.t === T.f32
              ? dv.getFloat32(a, true)
              : l.s === 1
                ? dv.getUint8(a)
                : l.t === T.u32
                  ? dv.getUint32(a, true)
                  : dv.getInt32(a, true);
          }),
        );
      }
      return out;
    }
    if (t.vec) return Array.from({ length: t.vec }, () => take('f32'));
    if (t.k === 'struct') return t.fields.map((f) => read(f.t, take));
    return take(t.k);
  };
  const flat = (t) =>
    t === T.str || t.k === 'arr'
      ? [T.i32, T.i32, T.i32]
      : t.vec
        ? Array(t.vec).fill(T.f32)
        : t.k === 'struct'
          ? t.fields.flatMap((f) => flat(f.t))
          : [t];
  const layout = (t) => {
    let off = 0,
      al = 1;
    const ls = flat(t).map((l) => {
      const s = l === T.u8 || l === T.bool ? 1 : l.bits === 64 ? 8 : 4;
      off = (off + s - 1) & -s;
      al = Math.max(al, s);
      const o = { t: l, off, s };
      off += s;
      return o;
    });
    return { ls, size: Math.max(1, (off + al - 1) & -al) };
  };
  return (g) => {
    if (!inst) {
      w = emitWasm(prog, { release: true, exportGlobals: true });
      inst = loadWasm(new WebAssembly.Module(w.bytes), w.locs, { print() {} });
      mem = inst.exports.memory;
      inst.exports.init();
    }
    const i = gs.indexOf(g);
    let k = 0;
    return read(g.t, () => {
      const v = inst.exports[`g${i}_${k++}`].value;
      return v;
    });
  };
}

export function shaders(res) {
  const { prog } = res;
  const cv = constReader(prog);
  const words = new Words();
  const [fast, film, grade] = ['__gpu_fast', '__gpu_film', '__gpu_grade'].map((n) => {
    const g = emitGLSL(
      prog,
      prog.roots.find((r) => r.name === n),
      cv,
      words,
    );
    return wrapShader(n, g);
  });
  return { fast, film, grade, words: words.size ? words.all() : null };
}
export const FILM_ROOTS = ['__film_info', '__gpu_fast', '__gpu_film', '__gpu_grade'];

// ---- who depends on what ----
export function graph(ck) {
  const own = ck.decls.filter((d) => !d.std && d.k !== 'use');
  const byName = new Map();
  for (const d of own) {
    const l = byName.get(d.name) || [];
    l.push(d);
    byName.set(d.name, l);
  }
  // Generic functions that nothing called yet have no resolved uses; fall back to the names they mention.
  for (const d of own)
    if (d.k === 'fn' && !d.uses.size)
      for (const t of lex(d.src, d.tok.file, d.tok.pos, d.end))
        if (t.k === 'id') for (const o of byName.get(t.v) || []) if (o !== d) ck.noteUse(d, o, t);
  const users = new Map(own.map((d) => [d, []]));
  for (const d of own) for (const [o, toks] of d.uses) if (users.has(o)) users.get(o).push({ by: d, toks });
  return { own, users };
}
export const label = (d) => (d.k === 'test' ? `test "${d.name}"` : d.film ? 'film' : `${d.k} ${d.name}`);
export function impact(ck, targets) {
  const { users } = graph(ck);
  const out = [];
  const seen = new Set(targets);
  let ring = targets;
  let step = 1;
  while (ring.length) {
    const next = [];
    for (const d of ring)
      for (const { by, toks } of users.get(d) || []) {
        if (!seen.has(by)) {
          seen.add(by);
          next.push(by);
          out.push({
            what: label(by),
            step,
            via: label(d),
            decl: by,
            places: toks.map((t) => {
              const { line, col } = lineCol(ck.files.get(t.file) || '', t.pos);
              return { file: t.file, line, col };
            }),
          });
        }
      }
    ring = next;
    step++;
  }
  return out;
}
const fnv = (s) => {
  let a = 2166136261,
    b = 5381;
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 16777619);
    b = (Math.imul(b, 33) + s.charCodeAt(i)) | 0;
  }
  return (a >>> 0).toString(16) + (b >>> 0).toString(16);
};
// Text of a declaration without comments or spacing, so reformatting never counts as a change.
export const fingerprint = (d) =>
  fnv(
    lex(d.src, d.tok.file, d.tok.pos, d.end)
      .map((t) => (t.k === 'eof' ? '' : d.src.slice(t.pos, t.end)))
      .join(' '),
  );
export function closure(d) {
  const seen = new Set([d]);
  const st = [d];
  while (st.length)
    for (const o of st.pop().uses.keys())
      if (!seen.has(o)) {
        seen.add(o);
        st.push(o);
      }
  return [...seen]
    .map((x) => (x.std ? 'std ' + x.name : fingerprint(x)))
    .sort()
    .join();
}

// Rename a top-level name everywhere, including inside text like "{name}".
export function rename(src, file, from, to, ck) {
  const d =
    ck.decls.find((x) => !x.std && x.name === from && x.k !== 'test') ||
    [...(ck.variants.get(from) || [])].find((v) => !v.d.std);
  if (!d) throw new Error(`there is no top-level \`${from}\` in ${file}`);
  if (!/^[A-Za-z_]\w*$/.test(to)) throw new Error(`\`${to}\` isn't a valid name`);
  if (ck.fns.has(to) || ck.types.has(to) || ck.consts.has(to) || ck.variants.has(to))
    throw new Error(`\`${to}\` already exists`);
  const spots = [];
  const scan = (toks) =>
    toks.forEach((t, i) => {
      if (t.k === 'str') t.v.forEach((p) => p.pos !== undefined && scan(lex(src, file, p.pos, p.end)));
      if (t.k !== 'id' || t.v !== from) return;
      const prev = toks[i - 1],
        next = toks[i + 1];
      if (prev?.v === '.' && next?.v !== '(' && !ck.variants.has(from)) return;
      if (next?.v === ':' && prev && ['(', ',', '{'].includes(prev.v)) return;
      if (prev && ['let', 'var', 'for'].includes(prev.v))
        throw new Error(
          `\`${from}\` is also a local variable (line ${lineCol(src, t.pos).line}); rename that first`,
        );
      spots.push(t);
    });
  scan(lex(src, file));
  let out = src;
  for (const t of spots.sort((a, b) => b.pos - a.pos)) out = out.slice(0, t.pos) + to + out.slice(t.end);
  return { src: out, count: spots.length };
}

// Re-indent by brackets; everything inside a line stays as written.
export function format(src, file) {
  const toks = lex(src, file);
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
  let k = 0,
    depth = 0;
  const out = [];
  for (let n = 0; n < starts.length; n++) {
    const end = n + 1 < starts.length ? starts[n + 1] - 1 : src.length;
    const text = src.slice(starts[n], end).trim();
    const line = [];
    while (k < toks.length && toks[k].k !== 'eof' && toks[k].pos < end) line.push(toks[k++]);
    let lead = 0;
    for (const t of line) {
      if (t.k === 'op' && '})]'.includes(t.v)) lead++;
      else break;
    }
    out.push(text ? '  '.repeat(Math.max(0, depth - lead)) + text : '');
    for (const t of line)
      if (t.k === 'op') {
        if ('{(['.includes(t.v)) depth++;
        else if ('})]'.includes(t.v)) depth--;
      }
  }
  return (
    out
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trimEnd() + '\n'
  );
}
