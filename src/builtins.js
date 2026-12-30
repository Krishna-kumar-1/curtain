// Functions the compiler knows by name because they need more than a normal
// signature can say: any-type arguments, growing lists, parallel maps, gradients.
// Everything else lives in std/*.ctn and is written in Curtain itself.
import { T, arr, vecT, heap, show, isTuple } from './types.js';
import { K, fxOf } from './lower.js';

const isArr = (t) => t.k === 'arr';
const n = (c, args, lo, hi, name, tok) => {
  const self = args[0]?.self ? 1 : 0;
  if (args.length < lo || args.length > hi)
    throw c.err(
      'E065',
      `\`${name}\` needs ${lo === hi ? lo - self : `${lo - self} to ${hi - self}`} value${hi - self === 1 ? '' : 's'}, but got ${args.length - self}`,
      tok,
    );
  const x = args.find((a) => a.name);
  if (x) throw c.err('E065', `\`${name}\` takes its values in order, without names`, x.at);
};
const get = (c, x, exp) => {
  const e = x.pre || c.ex(x.e, exp);
  if (!e || e.t === T.void) throw c.err('E052', "this doesn't give a value", x.e.tok);
  if (e.t === T.err) throw c.err('E000', '#quiet', x.e.tok);
  return e;
};
const place = (c, x, name) => {
  if (!x.mut)
    throw c.err('E067', `\`${name}\` changes this, so mark it with \`mut\``, x.e.tok, {
      hint: `write \`${name}(mut ...)\`, or call it as \`list.${name}(...)\``,
    });
  return { ...c.mutPlace(x.e), mutArg: true };
};
const listPlace = (c, x, name) => {
  const p = place(c, x, name);
  if (!isArr(p.t))
    throw c.err(
      'E068',
      `\`${name}\` works on lists, but this is ${show(p.t)}`,
      x.e.tok,
      p.t === T.str && name === 'push' ? { hint: 'add text with `+=`' } : {},
    );
  return p;
};
const num = (e) => e.t.num || e.t.vec;

// ---- JSON: one small reader and writer per type, written on demand ----
const q = (s) => `"${s.replace(/[\\"{}]/g, '\\$&')}"`;
const std = (c, name, args, tok, exp) =>
  c.resolveCall(
    c.ck.fns.get(name).filter((d) => d.std),
    name,
    args.map((e) => ({ e, pre: true, mut: true })),
    tok,
    exp,
  );
const jsonKind = (t) =>
  t.k === 'arr'
    ? 'list'
    : t.k !== 'struct'
      ? 'plain'
      : t.decl?.std && ['Option', 'Json'].includes(t.name)
        ? { Option: 'option', Json: 'any' }[t.name]
        : t.decl?.std && t.name === 'Map'
          ? t.args[0] === T.str
            ? 'map'
            : 'pairs'
          : 'own';
const jsonWriter = (t) => {
  const o = [`fn __put(mut out: str, v: ${show(t)}) {`];
  if (isTuple(t)) {
    t.fields.forEach((f, i) => o.push(`out += "${i ? ',' : '['}"`, `__jput(mut out, v.${i})`));
    o.push('out += "]"');
  } else if (!t.variants) {
    if (!t.fields.length) o.push('let _ = v', 'out += "\\{"');
    t.fields.forEach((f, i) =>
      o.push(`out += ${q((i ? ',' : '{') + JSON.stringify(f.name) + ':')}`, `__jput(mut out, v.${f.name})`),
    );
    o.push('out += "}"');
  } else {
    o.push('match v {');
    for (const v of t.variants) {
      const ns = v.ts.map((_, i) => 'x' + i);
      if (!ns.length) o.push(`${v.name} => { out += ${q(JSON.stringify(v.name))} }`);
      else
        o.push(
          `${v.name}(${ns.join(', ')}) => { out += ${q('{' + JSON.stringify(v.name) + ':' + (ns.length > 1 ? '[' : ''))}`,
          ...ns.flatMap((n, i) => [...(i ? ['out += ","'] : []), `__jput(mut out, ${n})`]),
          `out += "${ns.length > 1 ? ']' : ''}}" }`,
        );
    }
    o.push('}');
  }
  return [...o, '}'].join('\n');
};
const jsonReader = (t) => {
  const o = [`fn __get(mut j: __Json) -> ${show(t)}? {`];
  if (isTuple(t)) {
    o.push(`__j_open(mut j, '[')?`);
    t.fields.forEach((f, i) => o.push('__j_next(mut j)?', `let x${i}: ${show(f.t)} = __jget(mut j)?`));
    o.push(`__j_end(mut j, ']')?`, `Some((${t.fields.map((_, i) => 'x' + i).join(', ')}))`);
  } else if (!t.variants) {
    const opt = (f) => !f.def && f.t.name === 'Option';
    t.fields.forEach((f, i) => o.push(`var x${i}: ${show(f.t)}? = None`));
    o.push(`__j_open(mut j, '\\{')?`, `while !__j_shut(mut j, '}') {`, 'let k = __j_key(mut j)?');
    t.fields.forEach((f, i) => o.push(`if k == ${q(f.name)} { x${i} = Some(__jget(mut j)?)`, 'continue }'));
    o.push('__j_skip(mut j)?', '}', 'if j.err.len() > 0 { return None }');
    const given = t.fields
      .map((f, i) =>
        f.def ? null : `${f.name}: ${opt(f) ? `x${i} ?? None` : `__j_need(mut j, x${i}, ${q(f.name)})?`}`,
      )
      .filter(Boolean);
    const defs = t.fields.map((f, i) => [f, i]).filter(([f]) => f.def);
    o.push(`${defs.length ? 'var' : 'let'} out: ${show(t)} = ${t.name}(${given.join(', ')})`);
    for (const [f, i] of defs) o.push(`match x${i} { Some(v) => { out.${f.name} = v }`, 'None => {} }');
    o.push('Some(out)');
  } else {
    o.push('let (name, full) = __j_tag(mut j)?');
    for (const v of t.variants) {
      const n = v.ts.length;
      o.push(`if ${n ? '' : '!'}full && name == ${q(v.name)} {`);
      if (n > 1) o.push(`__j_open(mut j, '[')?`);
      v.ts.forEach((x, i) =>
        o.push(...(n > 1 ? ['__j_next(mut j)?'] : []), `let x${i}: ${show(x)} = __jget(mut j)?`),
      );
      if (n > 1) o.push(`__j_end(mut j, ']')?`);
      if (n) o.push(`__j_end(mut j, '}')?`);
      o.push(
        `return Some(${t.name}.${v.name}${n ? `(${v.ts.map((_, i) => 'x' + i).join(', ')})` : ''})`,
        '}',
      );
    }
    o.push(`__j_fail(mut j, "\`{name}\` isn't one of ${t.variants.map((v) => v.name).join(', ')}")`, 'None');
  }
  return [...o, '}'].join('\n');
};

// ---- text, pictures and models, prepared while compiling ----
const asset = (kind, type, opts, fields) => ({
  go(c, a, tok) {
    if (!c.f.isConst)
      throw c.err(
        'E070',
        `\`${kind}\` prepares its data before the program runs, so it can't be used here`,
        tok,
        {
          hint: `put it at the top level: \`const ${kind === 'letters' ? 'TITLE' : kind.toUpperCase()} = ${kind}(...)\``,
        },
      );
    const d = c.ck.types.get(type);
    if (!d?.std)
      throw c.err('E100', `\`${kind}\` belongs to films`, tok, { hint: 'add `use film` at the top' });
    const plain = (x) => {
      const e = x.e;
      if (e.k === 'str' && e.parts.length === 1 && 's' in e.parts[0]) return e.parts[0].s;
      if (e.k === 'int' || e.k === 'float') return Number(e.v);
      throw c.err('E070', 'this has to be written out here, because it is needed while compiling', e.tok);
    };
    const what = {};
    a.forEach((x, i) => {
      const n = x.name || (i === 0 ? 'of' : null);
      if (!n || (x.name && !(x.name in opts)))
        throw c.err(
          'E065',
          x.name ? `\`${kind}\` has no option \`${x.name}\`` : 'name this option',
          x.at || x.e.tok,
          {
            hint: `options are: ${Object.keys(opts).join(', ')}`,
          },
        );
      const v = plain(x);
      if (x.name && typeof v !== opts[x.name])
        throw c.err(
          'E101',
          `\`${x.name}\` should be ${opts[x.name] === 'string' ? 'text' : 'a number'}`,
          x.e.tok,
        );
      what[n] = v;
    });
    if (typeof what.of !== 'string')
      throw c.err(
        'E065',
        `\`${kind}\` needs ${kind === 'letters' ? 'the text to show' : 'a file name'} in quotes`,
        tok,
      );
    if (!c.ck.load.asset) throw c.err('E070', `\`${kind}\` isn't available here`, tok);
    const r = c.ck.load.asset(kind, what, tok.file);
    if (r.error) throw c.err('E071', r.error, a[0].e.tok, r.hint ? { hint: r.hint } : {});
    const t = c.ck.inst(d, []);
    const args = t.fields.map((f) => {
      const v = fields[f.name] ? fields[f.name](r) : r[f.name];
      if (isArr(f.t)) return { op: 'blob', data: v, t: f.t, own: true, fx: 0 };
      return K(f.t === T.bool ? !!v : f.t.int ? BigInt(v) : Math.fround(v), f.t);
    });
    return { op: 'mk', args, t, own: true, fx: 0 };
  },
});

const math1 = (name, ints) => ({
  fits: (t) => t.num || !!t.vec,
  go(c, a, tok, exp) {
    n(c, a, 1, 1, name, tok);
    let e = get(c, a[0], exp?.flt ? exp : undefined);
    if (e.t.lit) e = e.t === T.ilit && ints ? c.dflt(e) : c.co(e, exp?.flt ? exp : T.f32, tok);
    if (!num(e) || (e.t.int && !ints))
      throw c.err('E068', `\`${name}\` needs a decimal number, but this is ${show(e.t)}`, a[0].e.tok, {
        hint: e.t.int ? 'convert it: `f32(...)`' : undefined,
      });
    return c.intr(name, [e], e.t, tok);
  },
});
const math2 = (name) => ({
  fits: (t) => t.num || !!t.vec,
  go(c, a, tok, exp) {
    n(c, a, 2, 2, name, tok);
    let [x, y] = c.seq([
      () => get(c, a[0], exp?.num ? exp : undefined),
      () => get(c, a[1], exp?.num ? exp : undefined),
    ]);
    if (y.t.name === 'Var' || x.t.name === 'Var')
      return c.resolveCall(
        c.ck.fns.get(name),
        name,
        [
          { pre: x, e: a[0].e },
          { pre: y, e: a[1].e },
        ],
        tok,
        exp,
      );
    if (x.t.vec && !y.t.vec) y = c.intr('splat', [c.co(y, T.f32, a[1].e.tok)], x.t);
    else if (y.t.vec && !x.t.vec) x = c.intr('splat', [c.co(x, T.f32, a[0].e.tok)], y.t);
    [x, y] = c.pair(x, y, tok);
    if (x.t.lit) {
      x = c.dflt(x);
      y = c.dflt(y);
    }
    if (x.t !== y.t || !num(x)) throw c.mix(name, x, y, tok);
    return c.intr(name, [x, y], x.t, tok);
  },
});
const lib64 = (name) => ({
  fits: (t) => t === T.f64,
  go(c, a, tok) {
    const k = name === 'pow' || name === 'atan2' ? 2 : 1;
    n(c, a, k, k, name, tok);
    const es = c.seq(a.map((x) => () => c.co(get(c, x, T.f64), T.f64, x.e?.tok)));
    const r = c.intr('m64', es, T.f64, tok);
    r.fn = name;
    return r;
  },
});

const castTo = (k) => ({
  fits: (t) => t.num || t === T.bool || t.name === 'Var' || t === T.str,
  go(c, a, tok, exp) {
    n(c, a, 1, 1, k, tok);
    let e = get(c, a[0]);
    const t = T[k];
    if (c.ad && k === 'f32') {
      if (e.t.name === 'Var') return e;
      if (e.t.lit) return c.co(e, c.ck.varT(), tok);
      return c.callStd('__const', [c.cast(e, T.f32)], tok);
    }
    if (e.t.name === 'Var') return c.cast(c.fld(c.borrowPlace(e), 0), t);
    if (e.t === T.bool)
      return { op: 'sel', c: e, a: K(t.flt ? 1 : 1n, t), b: K(t.flt ? 0 : 0n, t), t, fx: e.fx };
    if (e.t === T.str)
      throw c.err('E101', `can't turn text into ${k} like this`, tok, {
        hint: t.flt
          ? "use `parse_float(text)`, which tells you if it isn't a number"
          : "use `parse_int(text)`, which tells you if it isn't a number",
      });
    if (!e.t.num) throw c.err('E101', `can't convert ${show(e.t)} to ${k}`, tok);
    return c.cast(e, t);
  },
});
const vecOf = (k) => ({
  go(c, a, tok) {
    if (c.ad)
      throw c.err('E031', "vectors can't be used inside `grad` yet", tok, {
        hint: 'use separate f32 values',
      });
    if (!a.length) return c.intr('splat', [K(0, T.f32)], vecT(k), tok);
    const es = c.seq(a.map((x) => () => get(c, x, T.f32)));
    let count = 0;
    es.forEach((e, i) => {
      if (!num(e))
        throw c.err('E101', `\`vec${k}\` is made of numbers, but this is ${show(e.t)}`, a[i].e.tok);
      count += e.t.vec || 1;
    });
    if (es.length === 1 && !es[0].t.vec) return c.intr('splat', [c.cast(c.f32(es[0]), T.f32)], vecT(k), tok);
    if (count !== k) throw c.err('E065', `\`vec${k}\` needs ${k} numbers, but got ${count}`, tok);
    const out = [];
    for (const e of es)
      if (e.t.vec) {
        const s = c.spill(e);
        for (let i = 0; i < e.t.vec; i++) out.push({ op: 'comp', e: s, sw: [i], t: T.f32, fx: 0 });
      } else out.push(c.cast(c.f32(e), T.f32));
    return { op: 'vec', args: out, t: vecT(k), fx: fxOf(...out), tok };
  },
});

const printer = (name, intr, nl) => ({
  go(c, a, tok) {
    const x = a.find((q) => q.name);
    if (x) throw c.err('E065', `\`${name}\` takes values without names`, x.at);
    const l = c.sb();
    a.forEach((q, i) => {
      if (i) c.sbLit(l, ' ');
      c.fmt(l, get(c, q), null);
    });
    if (nl) c.sbLit(l, '\n');
    return c.intr(intr, [c.loc(l)], T.void, tok, 1);
  },
});

export const BUILTINS = {
  print: printer('print', 'print', true),
  eprint: printer('eprint', 'eprint', true),
  write: printer('write', 'print', false),
  panic: {
    go(c, a, tok) {
      n(c, a, 1, 1, 'panic', tok);
      const l = c.sb();
      c.fmt(l, get(c, a[0]), null);
      c.emit({ op: 'ex', e: c.intr('panic', [c.loc(l)], T.void, tok, 1) });
      c.dead = true;
      return K(0, T.never);
    },
  },
  str: {
    fits: (t) => true,
    go(c, a, tok) {
      n(c, a, 1, 1, 'str', tok);
      const e = get(c, a[0]);
      const l = c.sb();
      c.fmt(l, e, null);
      return { op: 'take', e: c.loc(l), t: T.str, own: true, fx: 0 };
    },
  },
  len: {
    fits: (t) => isArr(t) || t === T.str,
    go(c, a, tok) {
      n(c, a, 1, 1, 'len', tok);
      const e = c.borrow(get(c, a[0]));
      if (!isArr(e.t) && e.t !== T.str)
        throw c.err(
          'E068',
          `\`len\` works on lists and text, but this is ${show(e.t)}`,
          a[0].e.tok,
          e.t.vec ? { hint: 'for the length of a vector use `length(v)`' } : {},
        );
      return c.intr('len', [e], T.i32, tok);
    },
  },
  push: {
    mut: true,
    fits: isArr,
    go(c, a, tok) {
      n(c, a, 2, 2, 'push', tok);
      const [p, v] = c.seq([
        () => listPlace(c, a[0], 'push'),
        ([p]) => c.own(c.co(get(c, a[1], p.t.el), p.t.el, a[1].e.tok, 'this list holds')),
      ]);
      return c.intr('push', [p, v], T.void, tok, 2);
    },
  },
  __pop: {
    mut: true,
    go(c, a, tok) {
      const p = listPlace(c, a[0], 'pop');
      return { ...c.intr('pop', [p], p.t.el, tok, 2) };
    },
  },
  clear: {
    mut: true,
    fits: (t) => isArr(t) || t === T.str,
    go(c, a, tok) {
      n(c, a, 1, 1, 'clear', tok);
      const p = place(c, a[0], 'clear');
      if (!heap(p.t)) throw c.err('E068', `can't clear ${show(p.t)}`, tok);
      if (p.t === T.str || !heap(p.t.el || p.t)) return c.intr('clear', [p], T.void, tok, 2);
      c.emit({ op: 'dropp', p });
      return K(0, T.void);
    },
  },
  reserve: {
    mut: true,
    fits: isArr,
    go(c, a, tok) {
      n(c, a, 2, 2, 'reserve', tok);
      const [p, k] = c.seq([() => listPlace(c, a[0], 'reserve'), () => c.toI32(get(c, a[1]), a[1].e.tok)]);
      return c.intr('reserve', [p, k], T.void, tok, 2);
    },
  },
  swap: {
    mut: true,
    fits: isArr,
    go(c, a, tok) {
      n(c, a, 3, 3, 'swap', tok);
      const [p, i, j] = c.seq([
        () => listPlace(c, a[0], 'swap'),
        () => c.toI32(get(c, a[1]), a[1].e.tok),
        () => c.toI32(get(c, a[2]), a[2].e.tok),
      ]);
      return c.intr('swap', [p, i, j], T.void, tok, 2);
    },
  },
  fill: {
    fits: (t) => t.int,
    go(c, a, tok, exp) {
      n(c, a, 2, 2, 'fill', tok);
      const w = isArr(exp || {}) ? exp.el : undefined;
      let [k, v] = c.seq([
        () => c.toI32(get(c, a[0]), a[0].e.tok),
        () => {
          const e = c.dflt(get(c, a[1], w));
          return w ? c.co(e, w, a[1].e.tok) : e;
        },
      ]);
      if (heap(v.t)) return c.callStd('__fill', [k, c.borrow(v)], tok);
      return c.intr('fill', [k, v], arr(v.t), tok);
    },
  },
  copy: {
    fits: () => true,
    go(c, a, tok) {
      n(c, a, 1, 1, 'copy', tok);
      const e = c.dflt(get(c, a[0]));
      const o = c.own(e);
      if (o.op === 'clone') o.keep = true;
      return o;
    },
  },
  take: {
    mut: true,
    fits: (t) => heap(t),
    go(c, a, tok) {
      n(c, a, 1, 1, 'take', tok);
      const p = place(c, a[0], 'take');
      if (!heap(p.t)) return p;
      return { op: 'take', e: p, t: p.t, own: true, fx: 2 };
    },
  },
  bytes: {
    fits: (t) => t === T.str,
    go(c, a, tok) {
      n(c, a, 1, 1, 'bytes', tok);
      const e = c.co(get(c, a[0]), T.str, tok);
      return { op: 'retag', e: c.own(e), t: arr(T.u8), own: true, fx: e.fx };
    },
  },
  text: {
    fits: (t) => t === arr(T.u8),
    go(c, a, tok) {
      n(c, a, 1, 1, 'text', tok);
      const e = c.co(get(c, a[0]), arr(T.u8), tok);
      return { op: 'retag', e: c.own(e), t: T.str, own: true, fx: e.fx };
    },
  },
  bits: {
    go(c, a, tok) {
      n(c, a, 1, 1, 'bits', tok);
      return c.intr('bits', [c.co(get(c, a[0], T.f32), T.f32, tok)], T.u32, tok);
    },
  },
  from_bits: {
    go(c, a, tok) {
      n(c, a, 1, 1, 'from_bits', tok);
      return c.intr('from_bits', [c.co(get(c, a[0], T.u32), T.u32, tok)], T.f32, tok);
    },
  },
  sqrt: math1('sqrt'),
  floor: math1('floor'),
  ceil: math1('ceil'),
  trunc: math1('trunc'),
  abs: math1('abs', true),
  min: math2('min'),
  max: math2('max'),
  __jput: {
    mut: true,
    go(c, a, tok) {
      const p = place(c, a[0], 'to_json');
      const v = c.borrow(c.dflt(get(c, a[1])));
      const k = jsonKind(v.t);
      if (k !== 'own') return std(c, k === 'plain' ? '__j_put' : '__j_put_' + k, [p, v], tok);
      const d = c.ck.gen('to_json ' + v.t.key, () => jsonWriter(v.t));
      return c.resolveCall(
        [d],
        'to_json',
        [
          { e: p, pre: true, mut: true },
          { e: v, pre: true },
        ],
        tok,
      );
    },
  },
  __jget: {
    mut: true,
    gives: 'Option',
    go(c, a, tok, exp) {
      const p = place(c, a[0], 'from_json');
      if (exp?.name !== 'Option') throw c.err('E061', "can't tell what type to read here", tok);
      const t = exp.args[0];
      const k = jsonKind(t);
      if (k !== 'own') return std(c, '__j_' + (k === 'plain' ? t.k : k), [p], tok, exp);
      const d = c.ck.gen('from_json ' + t.key, () => jsonReader(t));
      return c.resolveCall([d], 'from_json', [{ e: p, pre: true, mut: true }], tok, exp);
    },
  },
  __unix: {
    go(c, a, tok) {
      return c.intr('unix', [], T.f64, tok, 1);
    },
  },
  __zone: {
    go(c, a, tok) {
      return c.intr('zone', [], T.i32, tok, 1);
    },
  },
  letters: asset('letters', 'Letters', { font: 'string', detail: 'number', spacing: 'number' }, {}),
  photo: asset('photo', 'Photo', { size: 'number' }, {}),
  model: asset('model', 'Model', { detail: 'number' }, {}),
  // __has(name): did the program write its own version of this function? Decided while compiling.
  __has: {
    go(c, a) {
      return { ...K(!!c.ck.fns.get(a[0].e.parts[0].s)?.some((d) => !d.std), T.bool), known: true };
    },
  },
  now: {
    go(c, a, tok) {
      return c.intr('now', [], T.f64, tok, 1);
    },
  },
  __read_file: {
    go(c, a, tok) {
      const l = c.sb();
      const p = c.borrow(get(c, a[0]));
      const ok = c.spill({ ...c.intr('read_file', [p, c.loc(l)], T.bool, tok, 2), stable: false });
      return c.callStd('__opt_text', [ok, c.loc(l)], tok);
    },
  },
  __read_line: {
    go(c, a, tok) {
      const l = c.sb();
      const ok = c.spill({ ...c.intr('read_line', [c.loc(l)], T.bool, tok, 2), stable: false });
      return c.callStd('__opt_text', [ok, c.loc(l)], tok);
    },
  },
  __write_file: {
    go(c, a, tok) {
      const [p, d] = c.seq([() => c.borrow(get(c, a[0])), () => c.borrow(get(c, a[1]))]);
      return c.intr('write_file', [p, d], T.bool, tok, 1);
    },
  },
  __arg_count: {
    go(c, a, tok) {
      return c.intr('arg_count', [], T.i32, tok, 1);
    },
  },
  __arg: {
    go(c, a, tok) {
      const l = c.sb();
      c.emit({ op: 'ex', e: c.intr('arg', [c.toI32(get(c, a[0]), tok), c.loc(l)], T.void, tok, 2) });
      return { op: 'take', e: c.loc(l), t: T.str, own: true, fx: 0 };
    },
  },
  write_out: {
    go(c, a, tok) {
      n(c, a, 1, 1, 'write_out', tok);
      return c.intr('out', [c.borrow(c.co(get(c, a[0]), arr(T.u8), tok))], T.void, tok, 1);
    },
  },
  __str2f: {
    go(c, a, tok) {
      return c.intr('str2f', [c.borrow(get(c, a[0]))], T.f64, tok);
    },
  },
  // par_map(count, |i| value): runs on every core, and on SIMD lanes when the body allows it.
  par_map: {
    go(c, a, tok, exp) {
      n(c, a, 2, 2, 'par_map', tok);
      const k = c.toI32(get(c, a[0]), a[0].e.tok);
      if (a[1].e.k !== 'lambda' && a[1].e.k !== 'name')
        throw c.err('E068', '`par_map` needs a function for each item', a[1].e.tok, {
          hint: 'write `par_map(n, |i| ...)`',
        });
      if (c.ad) throw c.err('E031', "`par_map` can't be used inside `grad` yet", tok);
      const t32 = { k: 'tn', name: 'i32', args: [] };
      const R = { k: 'tn', name: 'R', args: [] };
      const env = { tv: new Map(), tps: ['R'] };
      if (isArr(exp || {})) env.tv.set('R', exp.el);
      const lam = c.lambda(a[1].e, { k: 'fnt', ps: [t32], ret: R }, env);
      const bad = lam.captures.find((x) => x.p.mode === 'mut');
      if (bad)
        throw c.err(
          'E069',
          `\`${bad.p.name}\` can't be changed inside \`par_map\`, because many items run at the same time`,
          a[1].e.tok,
          { hint: 'return a value for each item and combine the results afterwards' },
        );
      if (heap(lam.f.ret) || lam.f.ret === T.void)
        throw c.err(
          'E069',
          `each item of \`par_map\` must be a plain value, but this gives ${show(lam.f.ret)}`,
          a[1].e.tok,
        );
      return {
        op: 'parmap',
        n: k,
        f: lam.f,
        args: lam.captures.map((x) => x.arg),
        t: arr(lam.f.ret),
        own: true,
        fx: 1,
        tok,
      };
    },
  },
  // grad(f, x, ...): the value of f and how it changes with x, by reverse-mode differentiation.
  grad: {
    go(c, a, tok) {
      if (!c.ck.types.has('Var'))
        throw c.err('E100', '`grad` lives in the `ai` module', tok, {
          hint: 'add `use ai` at the top of the file',
        });
      if (c.ad) throw c.err('E031', "`grad` inside `grad` isn't supported yet", tok);
      if (a.length < 2)
        throw c.err('E065', '`grad` needs a function and the value to differentiate by', tok, {
          hint: '`grad(loss, weights, data)`',
        });
      if (a[0].e.k !== 'name' && a[0].e.k !== 'lambda')
        throw c.err('E068', '`grad` needs the name of a function first', a[0].e.tok);
      const es = c.seq(a.slice(1).map((x) => () => c.borrow(c.dflt(get(c, x)))));
      c.emit({ op: 'ex', e: c.callStd('__tape_reset', [], tok) });
      const adT = (t) =>
        t === T.f32
          ? c.ck.varT()
          : isArr(t)
            ? arr(adT(t.el))
            : t.k === 'struct' && t.decl && !t.decl.rawAd && touches(t)
              ? c.ck.inst(t.decl, t.args.map(adT), true)
              : t;
      const touches = (t) =>
        t === T.f32 ||
        (isArr(t) && touches(t.el)) ||
        (t.k === 'struct' && t.fields.some((f) => touches(f.t)));
      const zeros = (st) => st.fields.map(() => null);
      const lift = (c, e, leaf) => {
        const t = e.t,
          w = adT(t);
        if (t.vec) throw c.err('E031', "vectors can't be used inside `grad` yet", tok);
        if (w === t) return c.own(e);
        if (t === T.f32) return c.callStd(leaf ? '__leaf' : '__const', [e], tok);
        const f = c.ck.synth(`lift${leaf ? 1 : 0} ${t.key}`, [['v', t]], w, (c, v) => {
          if (t.k === 'struct') {
            const fs = t.fields.map((_, i) => {
              const x = lift(c, c.fld(v, i), leaf);
              return x.fx || x.own ? { op: 'take1', e: c.spill(x), t: x.t, own: x.own, fx: 0 } : x;
            });
            return {
              op: 'mk',
              args: fs.map((x) => (x.op === 'take1' ? (heap(x.t) ? { ...x, op: 'take' } : x.e) : x)),
              t: w,
              own: heap(w),
              fx: 0,
            };
          }
          const out = c.local('out', w, { owned: true, mut: true });
          out.temp = true;
          c.let_(out, { op: 'list', els: [], t: w, own: true, fx: 0 });
          const m = c.spill({ ...c.intr('len', [v], T.i32), stable: false });
          c.emit({ op: 'ex', e: c.intr('reserve', [c.loc(out), m], T.void, tok, 2) });
          const i = c.local('i', T.i32);
          const r = c.arm(() => {
            c.emit({
              op: 'ex',
              e: c.intr(
                'push',
                [
                  c.loc(out),
                  lift(
                    c,
                    { op: 'idx', a: v, i: c.loc(i), t: t.el, place: true, root: v.root, safe: true, fx: 0 },
                    leaf,
                  ),
                ],
                T.void,
                tok,
                2,
              ),
            });
          });
          c.closeArm(r);
          c.emit({ op: 'for', l: i, a: K(0n, T.i32), b: m, incl: false, body: r.blk });
          return { op: 'take', e: c.loc(out), t: w, own: true, fx: 0 };
        });
        return c.call(f, [e], tok);
      };
      const back = (c, e, t) => {
        if (t === T.f32) return c.callStd('__adjoint', [e], tok);
        if (!touches(t)) return c.own(e);
        const f = c.ck.synth('back ' + t.key, [['v', e.t]], t, (c, v) => {
          if (t.k === 'struct') {
            const fs = t.fields.map((q, i) => {
              const x = back(c, c.fld(v, i), q.t);
              const s = c.spill(x.own ? x : { ...x, stable: false });
              return heap(q.t) ? { op: 'take', e: s, t: q.t, own: true, fx: 0 } : s;
            });
            return { op: 'mk', args: fs, t, own: heap(t), fx: 0 };
          }
          const out = c.local('out', t, { owned: true, mut: true });
          out.temp = true;
          c.let_(out, { op: 'list', els: [], t, own: true, fx: 0 });
          const m = c.spill({ ...c.intr('len', [v], T.i32), stable: false });
          c.emit({ op: 'ex', e: c.intr('reserve', [c.loc(out), m], T.void, tok, 2) });
          const i = c.local('i', T.i32);
          const r = c.arm(() => {
            c.emit({
              op: 'ex',
              e: c.intr(
                'push',
                [
                  c.loc(out),
                  back(
                    c,
                    { op: 'idx', a: v, i: c.loc(i), t: v.t.el, place: true, root: v.root, safe: true, fx: 0 },
                    t.el,
                  ),
                ],
                T.void,
                tok,
                2,
              ),
            });
          });
          c.closeArm(r);
          c.emit({ op: 'for', l: i, a: K(0n, T.i32), b: m, incl: false, body: r.blk });
          return { op: 'take', e: c.loc(out), t, own: true, fx: 0 };
        });
        return c.call(f, [e], tok);
      };
      if (!touches(es[0].t))
        throw c.err(
          'E068',
          `\`grad\` can only differentiate by f32 values, but this is ${show(es[0].t)}`,
          a[1].e.tok,
        );
      const ls = es.map((e, i) => c.spill({ ...lift(c, e, i === 0), stable: false }, 'ad'));
      c.ad = true;
      const sv = c.f.env;
      c.f.env = { ...sv, ad: true };
      let y;
      try {
        const args = ls.map((e, i) => ({ pre: e, e: a[i + 1].e }));
        if (a[0].e.k === 'name')
          y = c.resolveCall(c.ck.fns.get(a[0].e.name) || [], a[0].e.name, args, a[0].e.tok, undefined);
        else
          throw c.err('E068', '`grad` needs a named function', a[0].e.tok, {
            hint: 'declare the loss with `fn` and pass its name',
          });
      } finally {
        c.ad = false;
        c.f.env = sv;
      }
      if (y.t.name !== 'Var')
        throw c.err(
          'E068',
          `\`grad\` needs a function that returns f32, but \`${a[0].e.name}\` returns ${show(y.t)}`,
          a[0].e.tok,
        );
      const r = c.spill({ ...y, stable: false });
      c.emit({ op: 'ex', e: c.callStd('__backward', [c.fld(r, 1)], tok) });
      const g = back(c, ls[0], es[0].t);
      const st = c.ck.inst(c.ck.types.get('Grad'), [es[0].t]);
      return { op: 'mk', args: [c.fld(r, 0), g], t: st, own: heap(st), fx: 1 };
    },
  },
};
// Apply a function to every f32 inside matching values, whatever structs and lists they are made of.
const leafwise = (leaf, count, extra) => ({
  mut: true,
  go(c, a, tok) {
    const es = a.map((x) => (x.mut ? { ...c.mutPlace(x.e), mutArg: true } : c.borrow(c.dflt(get(c, x)))));
    const mod = es.map((e) => (e.mutArg ? 'mut' : 'val'));
    const vals = es.slice(0, count),
      ex = es.slice(count);
    const go = (c, vs, xs) => {
      const t = vs[0].t;
      const has = (t) =>
        t === T.f32 || (isArr(t) && has(t.el)) || (t.k === 'struct' && t.fields.some((f) => has(f.t)));
      if (!has(t)) return;
      if (t === T.f32) {
        c.emit({ op: 'ex', e: c.callStd(leaf, [...vs, ...xs], tok) });
        return;
      }
      const f = c.ck.synth(
        `${leaf} ${t.key}`,
        [...vs.map((v, i) => ['p' + i, t, mod[i]]), ...xs.map((x, i) => ['x' + i, x.t])],
        T.void,
        (c, ...ps) => {
          const qs = ps.slice(0, count),
            zs = ps.slice(count);
          if (t.k === 'struct') {
            t.fields.forEach((_, i) =>
              go(
                c,
                qs.map((q) => c.fld(q, i)),
                zs,
              ),
            );
            return;
          }
          const n = c.spill({ ...c.intr('len', [qs[0]], T.i32), stable: false });
          const i = c.local('i', T.i32);
          const r = c.arm(() => {
            go(
              c,
              qs.map((q, k) => ({
                op: 'idx',
                a: q,
                i: { ...c.loc(i), stable: true },
                t: t.el,
                place: true,
                root: q.root,
                safe: k === 0,
                fx: 0,
                tok,
              })),
              zs,
            );
          });
          c.closeArm(r);
          c.emit({ op: 'for', l: i, a: K(0n, T.i32), b: n, incl: false, body: r.blk });
        },
      );
      c.emit({ op: 'ex', e: c.call(f, [...vs, ...xs], tok) });
    };
    go(c, vals, ex);
    return K(0, T.void);
  },
});
BUILTINS.__leaf_zero = leafwise('__zero1', 1);
BUILTINS.__leaf_sgd = leafwise('__sgd1', 2);
BUILTINS.__leaf_adam = leafwise('__adam1', 4);
for (const k of ['i32', 'i64', 'u8', 'u32', 'u64', 'f32', 'f64']) BUILTINS[k] = castTo(k);
for (const k of [2, 3, 4]) BUILTINS['vec' + k] = vecOf(k);
for (const k of ['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'exp', 'log', 'pow'])
  BUILTINS[k] = lib64(k);
