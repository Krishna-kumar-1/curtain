// SIMD backend: turns the function given to `par_map` into one that handles
// 8 or 16 items at once. Every variable becomes a vector with one value per
// item; `if` and loops become masks that say which items are still active.
// Code that can't run this way throws, and the caller falls back to one item at a time.
import { T, heap } from './types.js';
import { Diag } from './diag.js';
import { walkE, walkS, hints } from './passes.js';

const no = (why) => {
  throw new Diag('W100', `runs one item at a time: ${why}`);
};
const VT = { f32: 'vf', i32: 'vi', u32: 'vu', bool: 'vi' };
const XYZW = 'xyzw';

export function wide(prog, f, W) {
  if (!W.started) {
    W.started = true;
    W.vtypes.push(W.simdRuntime);
  }
  const leaves = (t, p = '') => {
    if (VT[t.k]) return [{ p, t }];
    if (t.vec) return [...XYZW].slice(0, t.vec).map((c) => ({ p: `${p}.${c}`, t: T.f32 }));
    if (t.k === 'struct' && !heap(t)) return t.fields.flatMap((x, i) => leaves(x.t, `${p}.f${i}`));
    return no(`it uses ${t.k}`);
  };
  const wt = (t) => {
    if (VT[t.k]) return VT[t.k];
    if (W.types.has(t)) return W.types.get(t);
    if (t.vec) {
      const n = 'w' + t.k;
      W.types.set(t, n);
      W.vtypes.push(`typedef struct { vf ${[...XYZW].slice(0, t.vec).join(', ')}; } ${n};`);
      return n;
    }
    if (t.k !== 'struct' || heap(t))
      return no(`it uses ${t.k === 'arr' ? 'a list inside the loop' : t.k === 'str' ? 'text' : t.k}`);
    const fs = t.fields.map((x, i) => `${wt(x.t)} f${i};`);
    const n = 'w' + W.ty(t);
    W.types.set(t, n);
    W.vtypes.push(`typedef struct { ${fs.join(' ')} } ${n};`);
    return n;
  };
  const isArr = (t) => t.k === 'arr' || t === T.str;
  const fresh = (() => {
    let n = 0;
    return (p) => `${p}${++n}`;
  })();
  const hazard = (e) => {
    let h = false;
    walkE(e, (x) => {
      if (x.op === 'call' || x.op === 'idx' || (x.op === 'bin' && x.t.int && '/%'.includes(x.o))) h = true;
    });
    return h;
  };
  const heavy = (b) => {
    let h = false;
    walkS(
      b,
      (s) => {
        if (['loop', 'for', 'ret', 'br', 'cont'].includes(s.op)) h = true;
      },
      (e) => {
        if (e.op === 'call' || e.op === 'idx') h = true;
      },
    );
    return h || b.length > 8;
  };
  const kills = (b) => {
    let h = false;
    walkS(b, (s) => {
      if (s.op === 'ret' || s.op === 'br' || s.op === 'cont') h = true;
    });
    return h;
  };
  const visit = (f) => {
    if (W.done.has(f)) {
      const r = W.done.get(f);
      if (r === 'busy') no('it calls itself');
      if (r.bad) throw r.bad;
      return r;
    }
    W.done.set(f, 'busy');
    try {
      const r = gen(f);
      W.done.set(f, r);
      return r;
    } catch (e) {
      W.done.set(f, { bad: e });
      throw e;
    }
  };
  const gen = (f) => {
    const name = 'w_' + W.fnName(f);
    const out = [];
    const L = W.lname;
    const sets = new Map();
    walkS(f.body, (s) => {
      if (s.op === 'let') sets.set(s.l, (sets.get(s.l) || 0) + 1);
      if (s.op === 'drop' || s.op === 'dropp') no('it frees memory');
    });
    let rets = 0;
    walkS(f.body, (s) => {
      if (s.op === 'ret') rets++;
    });
    const tail = f.body[f.body.length - 1];
    const simple = rets === 0 || (rets === 1 && tail?.op === 'ret');
    const ps = f.params.map((p) =>
      isArr(p.t) ? `${W.ty(p.t)} ${L(p)}` : `${wt(p.t)}${p.mode === 'mut' ? '*' : ''} ${L(p)}`,
    );
    const pick = (t, m, a, b) => {
      const x = VT[t.k];
      return `${x}_pick(${m}, ${a}, ${b})`;
    };
    const store = (t, dst, src, masked) => {
      if (!masked || VT[t.k]) {
        out.push(`${dst} = ${masked ? pick(t, 'm', src, dst) : src};`);
        return;
      }
      const s = fresh('s');
      out.push(`${wt(t)} ${s} = ${src};`);
      leaves(t).forEach((l) => out.push(`${dst}${l.p} = ${pick(l.t, 'm', s + l.p, dst + l.p)};`));
    };
    const one = (t, v) => `${VT[t.k]}_set(${t === T.bool ? (v ? '-1' : '0') : W.num(v, t)})`;
    const tmp = (t, v) => {
      const n = fresh('t');
      out.push(`${wt(t)} ${n} = ${v};`);
      return n;
    };
    const narrowed = (cond, fn) => {
      const o = fresh('o');
      out.push(`{ vi ${o} = m; m = m & ${cond}; if (any(m)) {`);
      fn();
      out.push(`} m = ${o}; }`);
    };
    const ref = (l) => (l.param && l.mode === 'mut' ? `(*${L(l)})` : L(l));
    const ex = (e) => {
      const t = e.t;
      switch (e.op) {
        case 'const':
          return one(t, e.v);
        case 'loc':
          if (isArr(t)) {
            if (!e.l.param) no('it builds a list');
            return L(e.l);
          }
          return ref(e.l);
        case 'glob': {
          const g = 'g_' + L(e.g);
          if (isArr(t)) return g;
          const n = fresh('g');
          out.push(`${wt(t)} ${n};`);
          leaves(t).forEach((l) =>
            out.push(`${n}${l.p} = ${VT[l.t.k]}_set(${l.t === T.bool ? `${g}${l.p} ? -1 : 0` : g + l.p});`),
          );
          return n;
        }
        case 'fld': {
          // A number inside a big constant: read just that number, for all items at once.
          let path = '',
            base = e;
          for (; base.op === 'fld'; base = base.e) path = `.f${base.i}${path}`;
          if (base.op === 'glob' && heap(base.t)) {
            const g = `g_${L(base.g)}${path}`;
            const n = fresh('g');
            out.push(`${wt(t)} ${n};`);
            leaves(t).forEach((l) =>
              out.push(`${n}${l.p} = ${VT[l.t.k]}_set(${l.t === T.bool ? `${g}${l.p} ? -1 : 0` : g + l.p});`),
            );
            return n;
          }
          return `${ex(e.e)}.f${e.i}`;
        }
        case 'comp': {
          const v = e.e.op === 'loc' || e.e.op === 'fld' ? ex(e.e) : tmp(e.e.t, ex(e.e));
          if (e.sw.length === 1) return `${v}.${XYZW[e.sw[0]]}`;
          return `(${wt(t)}){${e.sw.map((i) => `${v}.${XYZW[i]}`).join(', ')}}`;
        }
        case 'idx': {
          let path = '',
            base = e.a;
          for (; base.op === 'fld'; base = base.e) path = `.f${base.i}${path}`;
          if (path && base.op !== 'glob') no('it reads a list inside a list');
          const a = path ? `g_${L(base.g)}${path}` : ex(e.a);
          if (base.op !== 'loc' && base.op !== 'glob') no('it reads a list inside a list');
          if (e.a.t === T.str || !leaves(t)) no('it reads text');
          const i = tmp(T.i32, ex(e.i));
          if (!e.safe) out.push(`lane_check(m, ${i}, ${a}.len, ${W.at(e.tok)});`);
          const n = fresh('r');
          out.push(
            `${wt(t)} ${n}; { vi q = ${i} & m; if (${a}.len > 0) EACH { const ${W.ty(t)}* p = ${a}.p + q[l]; ${leaves(
              t,
            )
              .map((l) => `${n}${l.p}[l] = ${l.t === T.bool ? `(*p)${l.p} ? -1 : 0` : `(*p)${l.p}`};`)
              .join(' ')} } }`,
          );
          return n;
        }
        case 'mk': {
          const n = fresh('k');
          const as = e.args.map((x) => x && ex(x));
          out.push(`${wt(t)} ${n};`);
          as.forEach((x, i) =>
            x
              ? out.push(`${n}.f${i} = ${x};`)
              : leaves(t.fields[i].t).forEach((l) =>
                  out.push(`${n}.f${i}${l.p} = ${one(l.t, l.t.int ? 0n : 0)};`),
                ),
          );
          return n;
        }
        case 'vec':
          return `(${wt(t)}){${e.args.map(ex).join(', ')}}`;
        case 'cmp':
          return `((vi)(${ex(e.a)} ${e.o} ${ex(e.b)}))`;
        case 'not':
          return `(~${ex(e.e)})`;
        case 'and':
        case 'or': {
          const a = tmp(T.bool, ex(e.a));
          if (!hazard(e.b)) return `(${a} ${e.op === 'and' ? '&' : '|'} ${ex(e.b)})`;
          const r = tmp(T.bool, a);
          narrowed(e.op === 'and' ? a : `~${a}`, () => {
            const v = ex(e.b);
            out.push(`${r} = vi_pick(m, ${v}, ${r});`);
          });
          return r;
        }
        case 'sel': {
          const c = tmp(T.bool, ex(e.c));
          const n = fresh('s');
          out.push(`${wt(t)} ${n};`);
          if (!hazard(e.a) && !hazard(e.b)) {
            const a = tmp(t, ex(e.a)),
              b = tmp(t, ex(e.b));
            leaves(t).forEach((l) => out.push(`${n}${l.p} = ${pick(l.t, c, a + l.p, b + l.p)};`));
            return n;
          }
          narrowed(c, () => {
            const v = tmp(t, ex(e.a));
            out.push(`${n} = ${v};`);
          });
          narrowed(`~${c}`, () => {
            const v = tmp(t, ex(e.b));
            leaves(t).forEach((l) => out.push(`${n}${l.p} = ${pick(l.t, 'm', v + l.p, n + l.p)};`));
          });
          return n;
        }
        case 'neg': {
          const v = ex(e.e);
          if (!t.vec) return t.flt ? `(-${v})` : `(0 - ${v})`;
          const q = tmp(t, v);
          return `(${wt(t)}){${leaves(t)
            .map((l) => `-${q}${l.p}`)
            .join(', ')}}`;
        }
        case 'cast': {
          const s = e.e.t,
            v = ex(e.e);
          if (s === t) return v;
          if (s === T.f32)
            return t === T.i32
              ? `vf_to_i32(${v})`
              : t === T.u32
                ? `vf_to_u32(${v})`
                : no(`it converts to ${t.k}`);
          if (!VT[s.k] || !VT[t.k]) no(`it converts ${s.k} to ${t.k}`);
          return t === T.f32 ? `__builtin_convertvector(${v}, vf)` : `((${VT[t.k]})${v})`;
        }
        case 'bin': {
          const { o } = e;
          if (t.vec) {
            const a = tmp(e.a.t, ex(e.a)),
              b = tmp(e.b.t, ex(e.b));
            return `(${wt(t)}){${leaves(t)
              .map((l) => `${a}${e.a.t.vec ? l.p : ''} ${o} ${b}${e.b.t.vec ? l.p : ''}`)
              .join(', ')}}`;
          }
          if (!VT[t.k]) no(`it uses ${t.k}`);
          const a = ex(e.a),
            b = ex(e.b);
          if (t.int && '/%'.includes(o))
            return e.b.op === 'const' && e.b.v > 0n
              ? `(${a} ${o} ${b})`
              : `${VT[t.k]}_${o === '/' ? 'div' : 'rem'}(m, ${a}, ${b}, ${W.at(e.tok)})`;
          if (o === '<<' || o === '>>') return `(${a} ${o} (${b} & 31))`;
          return `(${a} ${o} ${b})`;
        }
        case 'call': {
          const g = visit(e.f);
          const as = e.args.map((x, i) => (e.f.params[i].mode === 'mut' ? `&${ex(x)}` : ex(x)));
          const c = `${g.name}(${['m', ...as].join(', ')})`;
          if (t === T.void) return c;
          return tmp(t, c);
        }
        case 'intr':
          return intr(e);
      }
      return no(
        e.op === 'str'
          ? 'it uses text'
          : e.op === 'list' || e.op === 'clone'
            ? 'it builds a list'
            : `it uses ${e.op}`,
      );
    };
    const intr = (e) => {
      const n = e.n,
        t = e.t,
        a = e.args;
      if (['sqrt', 'floor', 'ceil', 'trunc', 'abs', 'min', 'max'].includes(n)) {
        const vs = a.map((x) => tmp(x.t, ex(x)));
        if (t.vec)
          return `(${wt(t)}){${leaves(t)
            .map((l) => `vf_${n}(${vs.map((v) => v + l.p).join(', ')})`)
            .join(', ')}}`;
        if (!VT[t.k]) no(`it uses ${t.k}`);
        return `${VT[t.k]}_${n}(${vs.join(', ')})`;
      }
      if (n === 'splat') {
        const v = tmp(T.f32, ex(a[0]));
        return `(${wt(t)}){${leaves(t)
          .map(() => v)
          .join(', ')}}`;
      }
      if (n === 'bits') return `((vu)${ex(a[0])})`;
      if (n === 'from_bits') return `((vf)${ex(a[0])})`;
      if (n === 'len') return `vi_set(${ex(a[0])}.len)`;
      return no(n === 'm64' ? 'it uses f64' : n === 'panic' ? 'it can panic' : `it uses ${n}`);
    };
    const st = (b, top) => {
      b.forEach((s, k) => {
        switch (s.op) {
          case 'let':
            if (isArr(s.l.t)) no('it builds a list');
            store(s.l.t, L(s.l), ex(s.e), sets.get(s.l) > 1);
            break;
          case 'set': {
            const v = ex(s.e);
            if (s.p.op === 'idx' || heap(s.p.t)) no('it changes a list');
            store(s.p.t, ex(s.p), v, true);
            break;
          }
          case 'ex':
            out.push(ex(s.e) + ';');
            break;
          case 'blk':
            st(s.body, false);
            break;
          case 'if': {
            const c = tmp(T.bool, ex(s.c));
            const o = fresh('o'),
              q = fresh('q');
            const br = (x) => {
              if (heavy(x)) {
                out.push('if (any(m)) {');
                st(x, false);
                out.push('}');
              } else {
                out.push('{');
                st(x, false);
                out.push('}');
              }
            };
            out.push(`vi ${o} = m; m = ${o} & ${c};`);
            br(s.a);
            if (s.b?.length) {
              out.push(`vi ${q} = m; m = ${o} & ~${c};`);
              br(s.b);
              out.push(`m = m | ${q};`);
            } else out.push(`m = m | (${o} & ~${c});`);
            if (top && !simple && k < b.length - 1 && kills([s]))
              out.push(f.ret === T.void ? 'if (!any(m)) return;' : 'if (!any(m)) return ret;');
            break;
          }
          case 'loop':
          case 'for': {
            const o = `brk${++depth}`,
              c = `cnt${depth}`;
            stack.push({ o, c });
            out.push(`{ vi ${o} = vi_set(0);`);
            if (s.op === 'loop') {
              out.push(`while (any(m)) { vi ${c} = vi_set(0);`);
              st(s.body, false);
              out.push(`m = m | ${c}; }`);
            } else if (s.a.op === 'const' && s.b.op === 'const') {
              const i = fresh('i');
              out.push(
                `for (int32_t ${i} = ${s.a.v}; ${i} ${s.incl ? '<=' : '<'} ${s.b.v} && any(m); ${i}++) { vi ${c} = vi_set(0); ${L(s.l)} = ${VT[s.l.t.k] || no('of its loop type')}_set(${i});`,
              );
              st(s.body, false);
              out.push(`m = m | ${c}; }`);
            } else {
              const v = L(s.l),
                g = fresh('g');
              if (!VT[s.l.t.k]) no('of its loop type');
              store(s.l.t, v, ex(s.a), true);
              const hi = tmp(s.l.t, ex(s.b));
              out.push(
                `for (;;) { vi ${g} = m & (vi)(${v} ${s.incl ? '<=' : '<'} ${hi}); ${o} = ${o} | (m & ~${g}); m = ${g}; if (!any(m)) break; vi ${c} = vi_set(0);`,
              );
              st(s.body, false);
              out.push(`m = m | ${c}; ${v} = ${v} - (${VT[s.l.t.k]})m; }`);
            }
            out.push(`m = m | ${o}; }`);
            stack.pop();
            break;
          }
          case 'br': {
            const l = stack[stack.length - 1];
            out.push(`${l.o} = ${l.o} | m; m = vi_set(0);`);
            break;
          }
          case 'cont': {
            const l = stack[stack.length - 1];
            out.push(`${l.c} = ${l.c} | m; m = vi_set(0);`);
            break;
          }
          case 'ret':
            if (simple) {
              out.push(s.e ? `return ${ex(s.e)};` : 'return;');
              break;
            }
            if (s.e) store(f.ret, 'ret', ex(s.e), true);
            out.push('m = vi_set(0);');
            break;
          default:
            no(s.op);
        }
      });
    };
    let depth = 0;
    const stack = [];
    const rt = f.ret === T.void ? 'void' : wt(f.ret);
    const pset = new Set(f.params);
    for (const l of f.locals)
      if (!pset.has(l) && l.t !== T.void && l.t !== T.never)
        out.push(`${isArr(l.t) ? no('it builds a list') : wt(l.t)} ${L(l)};`);
    if (!simple && rt !== 'void') {
      out.push(`${rt} ret;`);
      leaves(f.ret).forEach((l) => out.push(`ret${l.p} = ${VT[l.t.k]}_set(0);`));
    }
    st(f.body, true);
    if (!simple && rt !== 'void') out.push('return ret;');
    const h = hints(f);
    W.code.push(
      `static inline ${h.inline ? '__attribute__((always_inline)) ' : ''}${h.pure ? '__attribute__((pure)) ' : ''}${rt} ${name}(${['vi m', ...ps].join(', ')}) {\n  ${out.join('\n  ')}\n}`,
    );
    return { name };
  };
  const g = visit(f);
  return {
    // Run LANES items starting at `i` and write their results to `dst`.
    store(args, i, dst) {
      const ps = f.params.slice(0, -1);
      const pre = [];
      const as = ps.map((p, k) => {
        if (isArr(p.t)) return args[k];
        const n = `u${k}`;
        pre.push(
          `${wt(p.t)} ${n}; ${leaves(p.t)
            .map(
              (l) =>
                `${n}${l.p} = ${VT[l.t.k]}_set(${l.t === T.bool ? `${args[k]}${l.p} ? -1 : 0` : args[k] + l.p});`,
            )
            .join(' ')}`,
        );
        return n;
      });
      return `{ vi n; EACH n[l] = ${i} + l; ${pre.join(' ')} ${wt(f.ret)} r = ${g.name}(${['vi_set(-1)', ...as, 'n'].join(', ')}); EACH { ${leaves(
        f.ret,
      )
        .map((l) => `${dst}[${i} + l]${l.p} = r${l.p}[l]${l.t === T.bool ? ' != 0' : ''};`)
        .join(' ')} } }`;
    },
  };
}
