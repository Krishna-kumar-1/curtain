// After lowering: keep only reachable functions, turn copies into moves when the
// source is never used again, order the constants, and mark what has side effects.
import { heap } from './types.js';
import { Diag } from './diag.js';

export function kids(e) {
  switch (e.op) {
    case 'fld':
    case 'comp':
    case 'cast':
    case 'neg':
    case 'not':
    case 'clone':
    case 'take':
    case 'retag':
      return [e.e];
    case 'idx':
      return [e.a, e.i];
    case 'bin':
    case 'cmp':
    case 'and':
    case 'or':
      return [e.a, e.b];
    case 'sel':
      return [e.c, e.a, e.b];
    case 'call':
    case 'intr':
    case 'vec':
    case 'mk':
      return e.args.filter(Boolean);
    case 'list':
      return e.els;
    case 'parmap':
      return [e.n, ...e.args];
    default:
      return [];
  }
}
export function walkE(e, fn) {
  fn(e);
  for (const k of kids(e)) walkE(k, fn);
}
export function stmtEs(s) {
  switch (s.op) {
    case 'let':
    case 'ex':
      return [s.e];
    case 'set':
      return [s.p, s.e];
    case 'if':
      return [s.c];
    case 'ret':
      return s.e ? [s.e] : [];
    case 'for':
      return [s.a, s.b];
    case 'dropp':
      return [s.p];
    default:
      return [];
  }
}
export function stmtBlocks(s) {
  switch (s.op) {
    case 'if':
      return s.b ? [s.a, s.b] : [s.a];
    case 'loop':
    case 'for':
    case 'blk':
      return [s.body];
    default:
      return [];
  }
}
export function walkS(b, fnS, fnE) {
  for (const s of b) {
    fnS && fnS(s);
    if (fnE) for (const e of stmtEs(s)) walkE(e, fnE);
    for (const k of stmtBlocks(s)) walkS(k, fnS, fnE);
  }
}

const IO = new Set([
  'print',
  'eprint',
  'out',
  'read_file',
  'write_file',
  'read_line',
  'now',
  'unix',
  'zone',
  'arg',
  'arg_count',
]);

function moves(f) {
  // Number every statement; a copy whose source has no later mention (and none in the same statement) becomes a move.
  const last = new Map(),
    count = new Map();
  let n = 0;
  walkS(f.body, (s) => {
    s.n = ++n;
    for (const e of stmtEs(s))
      walkE(e, (x) => {
        if (x.op === 'loc') {
          last.set(x.l, s.n);
          const k = s.n + ':' + x.l.id;
          count.set(k, (count.get(k) || 0) + 1);
        }
      });
  });
  walkS(f.body, (s) => {
    for (const e of stmtEs(s))
      walkE(e, (x) => {
        if (
          x.op === 'clone' &&
          !x.keep &&
          x.e.op === 'loc' &&
          x.e.l.owned &&
          x.e.l.loop === x.loop &&
          last.get(x.e.l) === s.n &&
          count.get(s.n + ':' + x.e.l.id) === 1
        )
          x.op = 'take';
      });
  });
}

export function finish(ck, roots, tests, every = []) {
  let seen = new Set(),
    order = [],
    globals = new Map();
  const visit = (f) => {
    if (seen.has(f)) return;
    seen.add(f);
    if (!f.body) return;
    if (!f.moved) {
      moves(f);
      f.moved = true;
    }
    f.calls = new Set();
    f.globs = new Set();
    f.io = false;
    f.pars = null;
    walkS(f.body, null, (e) => {
      if (e.op === 'call') f.calls.add(e.f);
      if (e.op === 'parmap') {
        f.calls.add(e.f);
        f.par = true;
        (f.pars ||= []).push(e);
      }
      if (e.op === 'glob') f.globs.add(e.g);
      if (e.op === 'intr' && IO.has(e.n)) f.io = true;
    });
    walkS(f.body, (s) => {
      if ((s.op === 'set' || s.op === 'dropp') && s.p.root?.init) f.io = true;
    });
    for (const g of f.calls) visit(g);
    for (const g of f.globs) {
      if (!globals.has(g)) {
        globals.set(g, g);
        visit(g.init);
      }
    }
    order.push(f);
  };
  const visitNew = (f) => {
    f.moved = true;
    visit(f);
  };
  visitNew.reset = () => {
    seen = new Set();
    globals = new Map();
  };
  visitNew.roots = new Set(roots);
  // Look at every function for mistakes first, then keep only what the program can reach.
  every.forEach(visit);
  roots.forEach(visit);
  // Side effects spread to callers.
  for (let ch = true; ch;) {
    ch = false;
    for (const f of order)
      if (!f.io && [...f.calls].some((g) => g.io)) {
        f.io = true;
        ch = true;
      }
  }
  for (const f of order)
    for (const p of f.pars || [])
      if (p.f.io)
        ck.errors.push(
          new Diag('E069', "the function given to `par_map` can't print, read files or use `grad`", p.tok, {
            hint: 'many items run at the same time, so the order would be random; return values and print them afterwards',
          }),
        );
  if (ck.errors.length) return null;
  if (every.length) {
    const io = new Set(order.filter((f) => f.io));
    seen = new Set();
    order = [];
    globals = new Map();
    roots.forEach(visit);
    order.forEach((f) => {
      f.io = io.has(f);
    });
  }
  bind(ck, order, visitNew);
  slices(ck, order, visitNew);
  // Constants in dependency order.
  const gs = [];
  const done = new Set();
  const deep = (f, acc, st) => {
    if (st.has(f)) return;
    st.add(f);
    for (const g of f.globs || []) acc.add(g);
    for (const c of f.calls || []) deep(c, acc, st);
  };
  const put = (g) => {
    if (done.has(g)) return;
    done.add(g);
    const acc = new Set();
    deep(g.init, acc, new Set());
    for (const d of acc) put(d);
    gs.push(g);
  };
  for (const g of globals.keys()) put(g);
  if (ck.errors.length) return null;
  return { fns: order, globals: gs, roots, tests, ck };
}

// Rebuild a tree of expressions, or a whole body, with `fn` applied to every expression (innermost first).
export function mapE(e, fn) {
  let r = e;
  const put = (k, v) => {
    if (v !== e[k]) r = r === e ? { ...e, [k]: v } : ((r[k] = v), r);
  };
  const list = (k) => {
    const n = e[k].map((x) => x && mapE(x, fn));
    if (n.some((x, i) => x !== e[k][i])) put(k, n);
  };
  switch (e.op) {
    case 'fld':
    case 'comp':
    case 'cast':
    case 'neg':
    case 'not':
    case 'clone':
    case 'take':
    case 'retag':
      put('e', mapE(e.e, fn));
      break;
    case 'idx':
      put('a', mapE(e.a, fn));
      put('i', mapE(e.i, fn));
      break;
    case 'bin':
    case 'cmp':
    case 'and':
    case 'or':
      put('a', mapE(e.a, fn));
      put('b', mapE(e.b, fn));
      break;
    case 'sel':
      put('c', mapE(e.c, fn));
      put('a', mapE(e.a, fn));
      put('b', mapE(e.b, fn));
      break;
    case 'call':
    case 'intr':
    case 'vec':
    case 'mk':
      list('args');
      break;
    case 'list':
      list('els');
      break;
    case 'parmap':
      put('n', mapE(e.n, fn));
      list('args');
      break;
  }
  return fn(r);
}
export function mapB(b, fn) {
  return b.map((s) => {
    const o = { ...s };
    for (const k of ['e', 'c', 'p']) if (o[k]?.op) o[k] = mapE(o[k], fn);
    if (s.op === 'for') {
      o.a = mapE(s.a, fn);
      o.b = mapE(s.b, fn);
    }
    if (s.op === 'if') {
      o.a = mapB(s.a, fn);
      o.b = s.b && mapB(s.b, fn);
    }
    if (s.body) o.body = mapB(s.body, fn);
    return o;
  });
}

// `text3d(p, TITLE)`: make a copy of text3d that reads TITLE directly. The GPU can't pass
// lists around, and everywhere else it saves work.
function bind(ck, order, add) {
  const base = (e) => {
    while (e.op === 'fld') e = e.e;
    return e.op === 'glob' && !e.g.mut;
  };
  const made = new Map();
  const same = (e) => (e.op === 'fld' ? `${same(e.e)}.${e.i}` : `g${e.g.id}`);
  const tie = (e) => {
    if (e.op !== 'call' || !e.f.body) return e;
    const hit = e.args.map((a, i) => e.f.params[i]?.mode === 'val' && heap(a.t) && a.op !== 'str' && base(a));
    if (!hit.some(Boolean)) return e;
    const key = e.f.id + ':' + e.args.map((a, i) => (hit[i] ? same(a) : '')).join();
    let f = made.get(key);
    if (!f) {
      f = { ...e.f, id: ++ck.ids, params: e.f.params.filter((_, i) => !hit[i]), tied: e.f };
      made.set(key, f);
      const to = new Map(e.f.params.map((p, i) => [p, hit[i] && e.args[i]]));
      f.locals = e.f.locals.filter((l) => !to.get(l));
      f.body = mapB(e.f.body, (x) => tie((x.op === 'loc' && to.get(x.l)) || x));
      f.moved = true;
    }
    return { ...e, f, args: e.args.filter((_, i) => !hit[i]) };
  };
  let any = false;
  for (const f of order)
    if (f.body && f.globs.size) {
      const b = mapB(f.body, tie);
      f.body = b;
      any = true;
    }
  if (!any || !made.size) return;
  const old = order.slice();
  order.length = 0;
  add.reset();
  old.filter((f) => add.roots.has(f)).forEach(add);
}

// `world(p, t).d` needs only the distance. Make a version of the function that
// returns just that field, so the work for colour and texture disappears.
function slices(ck, order, add) {
  const made = new Map();
  const pure = (f) => !f.io && !f.params.some((p) => p.mode === 'mut' || heap(p.t)) && !heap(f.ret);
  const part = (e, i) => {
    if (e.op === 'mk') return e.args[i] ? fixE(e.args[i]) : { op: 'const', v: 0, t: e.t.fields[i].t, fx: 0 };
    if (e.op === 'call' && pure(e.f) && e.f.body)
      return { ...e, f: slice(e.f, i), args: e.args.map(fixE), t: e.t.fields[i].t, own: false };
    return { op: 'fld', e: fixE(e), i, t: e.t.fields[i].t, fx: e.fx };
  };
  const fixE = (e) => {
    if (e.op === 'fld' && e.e.op === 'call' && pure(e.e.f)) return part(e.e, e.i);
    switch (e.op) {
      case 'fld':
      case 'comp':
      case 'cast':
      case 'neg':
      case 'not': {
        const x = fixE(e.e);
        return x === e.e ? e : { ...e, e: x };
      }
      case 'bin':
      case 'cmp':
      case 'and':
      case 'or':
        return { ...e, a: fixE(e.a), b: fixE(e.b) };
      case 'sel':
        return { ...e, c: fixE(e.c), a: fixE(e.a), b: fixE(e.b) };
      case 'call':
      case 'vec':
      case 'mk':
        return { ...e, args: e.args.map((x) => x && fixE(x)) };
      case 'intr':
        return e.t.k === 'void' ? e : { ...e, args: e.args.map(fixE) };
      default:
        return e;
    }
  };
  const fixB = (b, ret) =>
    b.map((s) => {
      switch (s.op) {
        case 'let':
        case 'ex':
          return { ...s, e: fixE(s.e) };
        case 'set':
          return { ...s, e: fixE(s.e) };
        case 'if':
          return { ...s, c: fixE(s.c), a: fixB(s.a, ret), b: s.b && fixB(s.b, ret) };
        case 'loop':
        case 'blk':
          return { ...s, body: fixB(s.body, ret) };
        case 'for':
          return { ...s, a: fixE(s.a), b: fixE(s.b), body: fixB(s.body, ret) };
        case 'ret':
          return s.e ? { ...s, e: ret == null ? fixE(s.e) : part(s.e, ret) } : s;
        default:
          return s;
      }
    });
  const slice = (f, i) => {
    const k = f.id + '#' + i;
    if (made.has(k)) return made.get(k);
    const n = { ...f, id: ++ck.ids, ret: f.ret.fields[i].t, slice: true };
    made.set(k, n);
    n.body = fixB(f.body, i);
    return n;
  };
  for (const f of order.slice()) if (f.body && !f.slice) f.body = fixB(f.body, null);
  const old = order.slice();
  order.length = 0;
  add.reset();
  old.filter((f) => add.roots.has(f)).forEach(add);
}

// Every type that needs a clone/drop helper, for the backends.
export function heapTypes(prog) {
  const out = new Set();
  const add = (t) => {
    if (!t || !heap(t) || out.has(t)) return;
    if (t.el) add(t.el);
    if (t.fields) t.fields.forEach((f) => add(f.t));
    out.add(t);
  };
  for (const f of prog.fns) {
    f.locals.forEach((l) => add(l.t));
    add(f.ret);
  }
  return [...out];
}

// What a C compiler can't easily see by itself: small loop-free functions should
// be inlined, and functions without effects can be dropped when unused.
export function hints(f) {
  if (f.hints) return f.hints;
  f.hints = { inline: false, pure: false };
  let loop = false,
    size = 0,
    effect = f.io || f.ret.k === 'void' || heap(f.ret) || f.params.some((p) => p.mode === 'mut' || heap(p.t));
  walkS(
    f.body,
    (s) => {
      size++;
      if (s.op === 'loop' || s.op === 'for') loop = true;
      if (s.op === 'drop' || s.op === 'dropp') effect = true;
    },
    (e) => {
      size++;
      if (e.op === 'call' && !hints(e.f).pure) effect = true;
      if (
        (e.op === 'idx' && !e.safe) ||
        (e.op === 'bin' && e.t.int && '/%'.includes(e.o) && e.b.op !== 'const') ||
        (e.op === 'intr' && (e.t.k === 'void' || e.n === 'pop')) ||
        e.op === 'parmap' ||
        e.op === 'list' ||
        e.op === 'clone'
      )
        effect = true;
    },
  );
  return (f.hints = { inline: !loop && size < 400, pure: !effect });
}
