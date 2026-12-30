// Lowering: one function body -> typed IR. This is where expressions get types,
// operators get resolved, and memory gets an owner:
//   * every value has exactly one owner; the owner frees it when its scope ends
//   * parameters are borrowed; `mut` parameters are borrowed exclusively
//   * copies are explicit in the IR (`clone`) and removed later when the source is never used again
import { Diag, closest } from './diag.js';
import { T, vecT, arr, heap, show, isTuple, isMap, PRIMS } from './types.js';
import { quiet, fix, fits, sigText, typeText, AUTO } from './check.js';
import { BUILTINS } from './builtins.js';

let lamIds = 0;
const RANGE = {
  i32: [-(2n ** 31n), 2n ** 31n - 1n],
  i64: [-(2n ** 63n), 2n ** 63n - 1n],
  u8: [0n, 255n],
  u32: [0n, 2n ** 32n - 1n],
  u64: [0n, 2n ** 64n - 1n],
};
export const K = (v, t) => ({ op: 'const', v, t, fx: 0, stable: true });
export const fxOf = (...es) => es.reduce((m, e) => Math.max(m, e?.fx || 0), 0);
const rootOf = (e) => e.root;

export class Ctx {
  constructor(ck, f, parent = null) {
    this.ck = ck;
    this.f = f;
    this.parent = parent;
    this.ad = !!f.env?.ad;
    this.scopes = [];
    this.blk = [];
    this.dead = false;
    this.loops = [];
    this.caps = new Map();
    this.own_ = [];
    this.decl = f.decl || parent?.decl || null;
  }
  err(code, msg, tok, extra) {
    return new Diag(code, msg, tok, extra);
  }
  get loopId() {
    return this.loops.length ? this.loops[this.loops.length - 1].id : 0;
  }

  // ---- locals and scopes ----
  push() {
    const s = { names: new Map(), owned: [] };
    this.scopes.push(s);
    return s;
  }
  get top() {
    return this.scopes[this.scopes.length - 1];
  }
  local(name, t, { mut = false, owned = false, scope = this.top, at = null } = {}) {
    const l = {
      id: ++this.ck.ids,
      name,
      t,
      mut,
      owned: owned && heap(t),
      loop: this.loopId,
      uses: 0,
      writes: 0,
      at,
    };
    this.f.locals.push(l);
    if (l.owned) scope.owned.push(l);
    return l;
  }
  loc(l) {
    l.uses++;
    return { op: 'loc', l, t: l.t, place: true, root: l, fx: 0, stable: !l.mut };
  }
  emit(s) {
    if (!this.dead) {
      s.tok ||= this.at;
      this.blk.push(s);
    }
  }
  let_(l, e) {
    this.emit({ op: 'let', l, e });
  }
  dropScope(s) {
    for (let i = s.owned.length - 1; i >= 0; i--) this.emit({ op: 'drop', l: s.owned[i] });
  }
  pop() {
    const s = this.scopes.pop();
    this.dropScope(s);
    this.lint(s);
    return s;
  }
  lint(s) {
    for (const [n, b] of s.names)
      if (b.k === 'loc' && b.l.at && !n.startsWith('_') && !this.f.lams?.length) {
        if (!b.l.uses && !(b.l.param && (this.f.decl?.hook || (b.l.mode === 'mut' && b.l.writes))))
          this.ck.warn('W001', `\`${n}\` is never used`, b.l.at, {
            hint: `remove it, or call it \`_${n}\` if that is on purpose`,
          });
        else if (b.l.uses && b.l.mut && !b.l.writes && b.l.isVar)
          this.ck.warn('W002', `\`${n}\` never changes`, b.l.at, { hint: 'use `let` instead of `var`' });
      }
  }
  spill(e, name = 't') {
    if (e.op === 'const' || (e.stable && !(heap(e.t) && e.own))) return e;
    const l = this.local(name, e.t, { owned: true });
    l.temp = true;
    this.let_(l, this.own(e));
    l.uses++;
    return { op: 'loc', l, t: e.t, place: true, root: l, fx: 0, stable: true, temp: true };
  }
  own(e) {
    if (!heap(e.t) || e.own) return e;
    return { op: 'clone', e, t: e.t, own: true, fx: e.fx, loop: this.loopId };
  }
  borrow(e) {
    return heap(e.t) && e.own ? this.spill(e) : e;
  }
  // Evaluate operands strictly left to right, even when a later one changes variables.
  seq(thunks) {
    const out = [];
    for (const th of thunks) {
      const pos = this.blk.length;
      const e = th(out);
      const tail = this.blk.splice(pos);
      const hard = tail.length > 0 || e?.fx === 2;
      out.forEach((o, i) => {
        if (o && !o.mutArg && o.op && o.op !== 'const' && !o.stable && (hard || (e?.fx === 1 && o.fx >= 1)))
          out[i] = this.spill(o);
      });
      this.blk.push(...tail);
      out.push(e);
    }
    return out;
  }
  bind(name, b, tok) {
    if (name !== '_') this.top.names.set(name, b);
  }
  look(name) {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const b = this.scopes[i].names.get(name);
      if (b) return b;
    }
    if (!this.parent) return null;
    if (this.caps.has(name)) return this.caps.get(name);
    const b = this.parent.look(name);
    if (!b) return null;
    let r;
    if (b.k === 'lam')
      r = {
        k: 'lam',
        lam: b.lam,
        hidden: (b.hidden || b.lam.captures.map((c) => c.arg)).map((h) =>
          this.capture(name, h.op ? h : this.parent.loc(h)),
        ),
      };
    else if (b.k === 'loc') r = { k: 'loc', l: this.capture(name, this.parent.loc(b.l)) };
    else if (b.k === 'alias') r = { k: 'loc', l: this.capture(name, b.e) };
    else r = b;
    this.caps.set(name, r);
    return r;
  }
  capture(name, arg) {
    const l = this.local(name, arg.t, {});
    l.mode = 'val';
    l.param = true;
    l.cap = arg;
    l.mut = !!arg.root?.mut;
    l.uses = 1;
    this.f.capList.push({ p: l, arg });
    return l;
  }
  // Called whenever a variable is about to be changed.
  markMut(l, tok) {
    if (!l || !l.id) return;
    if (l.init !== undefined || l.g) {
      if (!l.mut) throw this.err('E040', `\`${l.name}\` is a constant and can't change`, tok);
      return;
    }
    if (l.temp) return;
    if (!l.mut) {
      const what = l.param ? `parameter \`${l.name}\`` : `\`${l.name}\``;
      if (l.loopVar)
        throw this.err('E040', `loop variable \`${l.name}\` can't be changed`, tok, {
          hint: l.fromList
            ? `loop with an index and change the list itself: \`for i, ${l.name} in list { list[i] = ... }\``
            : 'use a `while` loop if you need custom steps',
        });
      throw this.err(
        'E040',
        `${what} can't be changed`,
        tok,
        l.param
          ? {
              hint:
                this.f.name === 'lambda'
                  ? `write \`|mut ${l.name}|\` if this function may change it`
                  : `declare it as \`mut ${l.name}: ${show(l.t)}\` if the caller should see the change, or copy it: \`var my_${l.name} = ${l.name}\``,
            }
          : {
              hint: `declare it with \`var ${l.name} = ...\``,
              fix: l.letTok ? fix(l.letTok, 'var') : undefined,
            },
      );
    }
    if (l.frozen)
      throw this.err('E041', `\`${l.name}\` can't change while ${l.frozen}`, tok, {
        hint: `finish first and change it afterwards, or work on a copy: \`${l.name}.copy()\``,
      });
    l.writes++;
    if (l.cap) {
      l.mode = 'mut';
      this.parent.markMut(l.cap.root, tok);
    }
  }
  freeze(root, why, fn) {
    if (!root) return fn();
    const o = root.frozen;
    root.frozen = o || why;
    try {
      return fn();
    } finally {
      root.frozen = o;
    }
  }

  // ---- function shells ----
  param(name, t, mode, at) {
    const l = this.local(name, t, { mut: mode === 'mut', at });
    l.param = true;
    l.mode = mode;
    this.f.params.push(l);
    return { op: 'loc', l, t, place: true, root: l, fx: 0, stable: mode !== 'mut' };
  }
  params(d, lams) {
    this.push();
    d.params.forEach((p, i) => {
      if (p.type.k === 'fnt') {
        const lam = lams[i];
        const hidden = lam.captures.map((c) => this.param(p.name, c.p.t, c.p.mode, null).l);
        this.bind(p.name, { k: 'lam', lam, hidden });
      } else {
        const e = this.param(p.name, this.ck.resolve(p.type, this.f.env, d), p.mut ? 'mut' : 'val', p.at);
        this.bind(p.name, { k: 'loc', l: e.l });
      }
    });
  }
  body(b) {
    if (!this.scopes.length) this.push();
    const f = this.f;
    const want = f.ret !== T.void && !f.isTest;
    const r = this.arm(() => this.blockVal(b, want, f.ret || undefined));
    this.blk = r.blk;
    this.dead = r.dead;
    this.scopes.push(r.sc);
    if (!r.dead) {
      if (r.v) this.ret(r.v, b.stmts[b.stmts.length - 1].tok);
      else if (this.poison) this.dropScope(r.sc);
      else if (f.ret && f.ret !== T.void)
        throw this.err(
          'E042',
          `\`${f.name}\` should return ${show(f.ret)}, but can reach its end without returning anything`,
          b.endTok || b.tok,
          { hint: 'end with a value or a `return`' },
        );
      else {
        if (!f.ret) f.ret = T.void;
        this.dropScope(r.sc);
      }
    }
    this.scopes.pop();
    this.lint(r.sc);
    this.lint(this.scopes[0]);
    f.body = this.blk;
  }
  synthBody(build) {
    this.push();
    const v = build();
    if (v) this.ret(v);
    else this.pop();
    this.f.body = this.blk;
  }
  constBody(ast, t, forceGlobal) {
    this.push();
    let e = this.ex(ast, t || undefined);
    if (t) e = this.co(e, t, ast.tok);
    else e = this.dflt(e);
    if (e.t === T.void) throw this.err('E043', 'a constant needs a value', ast.tok);
    this.f.ret = e.t;
    const lit = (x) => x.op === 'const' || x.op === 'str' || (x.op === 'vec' && x.args.every(lit));
    if (!forceGlobal && !this.blk.length && lit(e)) return e;
    this.ret(e);
    this.f.body = this.blk;
    return null;
  }
  ret(e, tok) {
    const f = this.f;
    if (e) {
      if (!f.ret) {
        e = this.dflt(e);
        f.ret = e.t;
      } else e = this.co(e, f.ret, tok, `\`${f.name}\` returns`);
      if (e.t === T.void) {
        this.emit({ op: 'ex', e });
        e = null;
      }
    } else if (!f.ret) f.ret = T.void;
    const live = this.scopes.some((s) => s.owned.length);
    if (e) {
      e = this.own(e);
      if (live) {
        const l = this.local('ret', e.t);
        this.let_(l, e);
        this.scopes
          .slice()
          .reverse()
          .forEach((s) => this.dropScope(s));
        this.emit({ op: 'ret', e: { op: 'loc', l, t: e.t, raw: true } });
      } else this.emit({ op: 'ret', e });
    } else {
      this.scopes
        .slice()
        .reverse()
        .forEach((s) => this.dropScope(s));
      this.emit({ op: 'ret', e: null });
    }
    this.dead = true;
  }

  // ---- blocks and branches ----
  arm(fn) {
    const sb = this.blk,
      sd = this.dead;
    this.blk = [];
    this.dead = false;
    const sc = this.push();
    const v = fn();
    const r = { blk: this.blk, v, dead: this.dead, sc };
    this.scopes.pop();
    this.blk = sb;
    this.dead = sd;
    return r;
  }
  closeArm(r, dest) {
    if (r.dead) return;
    const sb = this.blk,
      sd = this.dead;
    this.blk = r.blk;
    this.dead = false;
    if (dest && r.v) this.let_(dest, this.own(this.co(r.v, dest.t, r.tok, 'the other branch gives')));
    else if (r.v && (r.v.fx || r.v.own)) this.discard(r.v);
    this.dropScope(r.sc);
    this.lint(r.sc);
    r.blk = this.blk;
    this.blk = sb;
    this.dead = sd;
  }
  blockVal(b, want, exp) {
    const n = b.stmts.length;
    for (let i = 0; i < n; i++) {
      const s = b.stmts[i];
      if (this.dead) {
        this.ck.warn('W003', 'this can never run', s.tok);
        break;
      }
      if (i === n - 1 && want && s.k === 'expr') {
        this.at = s.tok;
        return this.ex(s.e, exp);
      }
      try {
        this.stmt(s);
      } catch (e) {
        if (!(e instanceof Diag)) throw e;
        this.ck.report(e);
        this.f.bad = true;
        this.poison = true;
        for (const n of s.k === 'let' ? [s.name] : s.k === 'lets' ? s.names.map((x) => x.v) : [])
          this.bind(n, { k: 'loc', l: this.local(n, T.err, { mut: true }) });
      }
    }
    return null;
  }
  // Shared by `if` and `match`: a chain of (condition, body) pairs.
  choose(arms, want, exp, tok) {
    const rs = [];
    const pre = this.blk;
    const rec = (i) => {
      const a = arms[i];
      const c = a.c ? a.c() : null;
      const r = this.arm(a.body);
      r.tok = a.tok || tok;
      r.c = c;
      rs.push(r);
      let els = null;
      if (c && i + 1 < arms.length) {
        const s = this.blk;
        this.blk = [];
        rec(i + 1);
        els = this.blk;
        this.blk = s;
      }
      r.finish = { blk: this.blk, els };
    };
    const at = pre.length;
    rec(0);
    const total = !rs[rs.length - 1].c;
    const live = rs.filter((r) => !r.dead);
    let t = null,
      dest = null,
      res = null;
    if (want) {
      if (!total)
        throw this.err('E044', 'this `if` has no `else`, so there would be no value when it is false', tok, {
          hint: 'add `else { ... }`, or put a value after the `if`',
        });
      const vs = live.filter((r) => r.v);
      const miss = live.find((r) => !r.v);
      if (vs.length) {
        if (miss) throw this.err('E044', 'this branch gives no value, but another one does', miss.tok);
        t =
          exp && !exp.lit && vs.every((r) => fits(r.v.t, exp) >= 0)
            ? exp
            : vs.map((r) => r.v.t).find((x) => !x.lit && x !== T.never && x !== T.err) ||
              (vs.some((r) => r.v.t === T.flit)
                ? this.ad
                  ? this.ck.varT()
                  : T.f32
                : vs[0].v.t === T.ilit
                  ? T.i32
                  : vs[0].v.t);
        if (t !== T.void) {
          if (
            rs.length === 2 &&
            !heap(t) &&
            t.k !== 'struct' &&
            pre.length === at &&
            rs.every((r) => !r.dead && !r.blk.length && !r.sc.owned.length && !r.v.fx)
          ) {
            const [a, b] = rs.map((r) => this.co(r.v, t, r.tok));
            rs.forEach((r) => this.lint(r.sc));
            return { op: 'sel', c: rs[0].c, a, b, t, fx: rs[0].c.fx };
          }
          dest = this.local('v', t, { owned: true });
          dest.temp = true;
        }
      }
    }
    const build = (i) => {
      const r = rs[i];
      this.closeArm(r, dest);
      const els = i + 1 < rs.length ? (build(i + 1), r.finish.els) : null;
      r.finish.blk.push(r.c ? { op: 'if', c: r.c, a: r.blk, b: els } : { op: 'blk', body: r.blk });
    };
    if (!this.dead) build(0);
    if (total && !live.length) this.dead = true;
    if (dest) {
      res = this.loc(dest);
      res.stable = true;
      if (heap(t)) return { op: 'take', e: res, t, own: true, fx: 0 };
      return res;
    }
    return want && total && !live.length ? { op: 'const', v: 0, t: T.never, fx: 0 } : null;
  }
  cond(ast) {
    const e = this.ex(ast);
    if (e.t !== T.bool && e.t !== T.err)
      throw this.err('E045', `a condition must be true or false, but this is ${show(e.t)}`, ast.tok, {
        hint: e.t.num
          ? 'compare it, for example `x != 0`'
          : e.t.heap
            ? 'check its size, for example `x.len() > 0`'
            : undefined,
      });
    return e;
  }
  ifx(a, want, exp) {
    if (a.c.k === 'call' && a.c.f.name === '__has') {
      const on = this.ex(a.c).v;
      const b = on ? a.a : a.b;
      return b
        ? this.choose([{ body: () => this.blockVal(b, want, exp), tok: b.tok }], want, exp, a.tok)
        : null;
    }
    const arms = [
      {
        c: () => this.cond(a.c),
        body: () => this.blockVal(a.a, want, exp),
        tok: a.a.stmts[a.a.stmts.length - 1]?.tok || a.tok,
      },
    ];
    if (a.b)
      arms.push({
        body: () => this.blockVal(a.b, want, exp),
        tok: a.b.stmts[a.b.stmts.length - 1]?.tok || a.tok,
      });
    return this.choose(arms, want, exp, a.tok);
  }
  match(a, want, exp) {
    let e = this.ex(a.e);
    if (e.t.lit) e = this.dflt(e);
    e = e.place && e.root && !e.own ? this.stab(e) : this.spill(e, 'm');
    if (!e.place && e.op !== 'const') e = this.spill({ ...e, stable: false }, 'm');
    const en = e.t.k === 'struct' && e.t.variants ? e.t : null;
    const seen = new Set();
    let all = false;
    const arms = [];
    if (e.t.k === 'struct' && !en)
      throw this.err('E046', `can't match on the struct ${show(e.t)}`, a.e.tok, {
        hint: 'match on one of its fields, or use `if`',
      });
    for (const m of a.arms) {
      if (all) {
        this.ck.warn('W003', 'this case can never match, an earlier one already covers it', m.tok);
        break;
      }
      let c = null;
      let any = false;
      let bindOf = null;
      const or = (x) => {
        c = c ? { op: 'or', a: c, b: x, t: T.bool, fx: 0 } : x;
      };
      for (const p of m.pats) {
        if (
          p.k === 'any' ||
          (p.k === 'variant' &&
            !p.has &&
            !p.en &&
            !(en && en.variants.some((v) => v.name === p.name)) &&
            !(
              en &&
              closest(
                p.name,
                en.variants.map((v) => v.name),
              )
            ) &&
            p.name[0] === p.name[0].toLowerCase())
        ) {
          any = true;
          if (p.k === 'variant') bindOf = { p, whole: true };
          continue;
        }
        if (p.k === 'variant') {
          if (!en)
            throw this.err('E046', `\`${p.name}\` is a variant, but this value is ${show(e.t)}`, p.tok);
          const i = en.variants.findIndex((v) => v.name === p.name);
          if (i < 0) {
            const s = closest(
              p.name,
              en.variants.map((v) => v.name),
            );
            throw this.err(
              'E047',
              `${show(en)} has no variant \`${p.name}\``,
              p.tok,
              s
                ? { hint: `did you mean \`${s}\`?`, fix: fix(p.tok, s) }
                : { hint: `it has: ${en.variants.map((v) => v.name).join(', ')}` },
            );
          }
          const v = en.variants[i];
          if (p.has && p.binds.length !== v.ts.length)
            throw this.err(
              'E048',
              `\`${v.name}\` holds ${v.ts.length} value${v.ts.length === 1 ? '' : 's'}, but the pattern names ${p.binds.length}`,
              p.tok,
              { hint: `write \`${v.name}${v.ts.length ? `(${v.ts.map(() => '_').join(', ')})` : ''}\`` },
            );
          if (p.has && p.binds.some((b) => b.v !== '_')) {
            if (m.pats.length > 1)
              throw this.err('E048', "patterns joined with `|` can't name values", p.tok);
            bindOf = { p, v };
          }
          if (seen.has(i)) this.ck.warn('W003', `\`${v.name}\` is already handled above`, p.tok);
          if (!m.guard) seen.add(i);
          or({ op: 'cmp', o: '==', a: this.fld(e, 0), b: K(BigInt(i), T.i32), t: T.bool, fx: 0 });
        } else {
          const x = this.co(this.ex(p.e, e.t), e.t, p.tok);
          if (e.t === T.bool && x.op === 'const' && !m.guard) seen.add('b' + x.v);
          or(this.eq(e, x, p.tok));
        }
      }
      const done =
        !m.guard &&
        (any || (en && seen.size === en.variants.length) || (seen.has('btrue') && seen.has('bfalse')));
      if (done) all = true;
      const binds = () => {
        if (!bindOf) return;
        if (bindOf.whole) {
          this.bind(bindOf.p.name, { k: 'alias', e });
          return;
        }
        bindOf.p.binds.forEach((b, j) => {
          if (b.v === '_') return;
          const s = this.fld(e, bindOf.v.slots[j]);
          if (heap(s.t)) this.bind(b.v, { k: 'alias', e: s, at: b });
          else {
            const l = this.local(b.v, s.t, { at: m.guard ? null : b });
            this.let_(l, s);
            this.bind(b.v, { k: 'loc', l });
          }
        });
      };
      const frz = (fn) =>
        heap(e.t) && bindOf ? this.freeze(e.root, 'a `match` is looking inside it', fn) : fn();
      if (m.guard) {
        // Bind first, then test the guard: `pattern && guard`.
        const g = this.arm(() => {
          binds();
          return frz(() => this.cond(m.guard));
        });
        const l = this.local('g', T.bool);
        const cc = c;
        arms.push({
          c: () => {
            this.let_(l, K(false, T.bool));
            const r = g;
            this.closeArm(r, l);
            this.emit(cc ? { op: 'if', c: cc, a: r.blk, b: null } : { op: 'blk', body: r.blk });
            return this.loc(l);
          },
          body: () => {
            binds();
            return frz(() => this.blockVal(m.body, want, exp));
          },
          tok: m.tok,
        });
      } else
        arms.push({
          c: done
            ? null
            : (
                (cc) => () =>
                  cc
              )(c),
          body: () => {
            binds();
            return frz(() => this.blockVal(m.body, want, exp));
          },
          tok: m.body.stmts[m.body.stmts.length - 1]?.tok || m.tok,
        });
    }
    if (!all) {
      const miss = en
        ? en.variants
            .filter((_, i) => !seen.has(i))
            .map((v) => `\`${v.name}\``)
            .join(', ')
        : null;
      if (want || en)
        throw this.err(
          'E049',
          en ? `this \`match\` doesn't handle ${miss}` : "this `match` doesn't cover every value",
          a.tok,
          { hint: 'add the missing case, or `_ => ...` for everything else' },
        );
    }
    if (!arms.length) return null;
    return this.choose(arms, want, exp, a.tok);
  }

  // ---- statements ----
  stmt(s) {
    if (s.k === 'bad') {
      this.poison = true;
      if (s.name) this.bind(s.name, { k: 'loc', l: this.local(s.name, T.err, { mut: true }) });
      return;
    }
    this.at = s.tok;
    if (s.k === 'let') return this.letStmt(s);
    if (s.k === 'lets') return this.letsStmt(s);
    this.push();
    switch (s.k) {
      case 'expr': {
        const e = s.e;
        if (e.k === 'if') {
          this.ifx(e, false);
          break;
        }
        if (e.k === 'match') {
          this.match(e, false);
          break;
        }
        const v = this.ex(e);
        if (!v) break;
        if (!['call', 'try', 'blockx'].includes(e.k))
          throw this.err('E050', 'this value is computed but never used', s.tok, {
            hint:
              e.k === 'bin' && e.o === '=='
                ? 'to assign, use a single `=`'
                : 'assign it to something, return it, or remove the line',
          });
        this.discard(v);
        break;
      }
      case 'blk': {
        const r = this.arm(() => this.blockVal(s.body, false));
        this.closeArm(r);
        this.emit({ op: 'blk', body: r.blk });
        if (r.dead) this.dead = true;
        break;
      }
      case 'assign':
        this.assign(s);
        break;
      case 'ret': {
        if (this.f.isTest || this.f.isConst) throw this.err('E051', "`return` can't be used here", s.tok);
        if (!s.e && this.f.ret && this.f.ret !== T.void)
          throw this.err('E042', `\`${this.f.name}\` must return ${show(this.f.ret)}`, s.tok);
        if (s.e && this.f.ret === T.void)
          throw this.err('E042', `\`${this.f.name}\` doesn't declare a return type`, s.tok, {
            hint: `add \`-> type\` after the parameters`,
          });
        this.ret(s.e ? this.ex(s.e, this.f.ret || undefined) : null, s.tok);
        break;
      }
      case 'break':
      case 'continue': {
        const l = this.loops[this.loops.length - 1];
        if (!l) throw this.err('E051', `\`${s.k}\` only works inside a loop`, s.tok);
        for (let i = this.scopes.length - 1; i >= l.depth; i--) this.dropScope(this.scopes[i]);
        this.emit({ op: s.k === 'break' ? 'br' : 'cont' });
        if (s.k === 'break') l.broke = true;
        this.dead = true;
        break;
      }
      case 'while':
        this.while_(s);
        break;
      case 'for':
        this.for_(s);
        break;
      case 'assert':
        this.assert(s);
        break;
    }
    this.pop();
  }
  discard(v) {
    if (!v || v.t === T.never) return;
    if (heap(v.t) && v.own) this.spill(v);
    else if (v.fx || v.op === 'call' || v.op === 'intr') this.emit({ op: 'ex', e: v });
  }
  letStmt(s) {
    const scope = this.top;
    this.push();
    const t = s.type ? this.ck.resolve(s.type, this.f.env, this.decl) : null;
    let e = this.ex(s.e, t || undefined);
    if (!e || e.t === T.void)
      throw this.err('E052', `this doesn't give a value, so \`${s.name}\` would be empty`, s.e.tok);
    e = t ? this.co(e, t, s.e.tok, `\`${s.name}\` is declared as`) : this.dflt(e);
    const old = scope.names.get(s.name);
    if (old)
      throw this.err('E053', `\`${s.name}\` already exists in this block`, s.at, {
        hint: old.l?.mut
          ? `to change it, write \`${s.name} = ...\` without \`${s.mut ? 'var' : 'let'}\``
          : 'pick another name',
      });
    const l = this.local(s.name, e.t, { mut: s.mut, owned: true, scope, at: s.at });
    l.isVar = s.mut;
    l.letTok = s.mut ? null : s.tok;
    this.let_(l, this.own(e));
    this.pop();
    scope.names.set(s.name, { k: 'loc', l });
  }
  // let (a, b) = pair
  letsStmt(s) {
    const scope = this.top;
    this.push();
    const e = this.ex(s.e);
    if (!e || e.t === T.void) throw this.err('E052', "this doesn't give a value", s.e.tok);
    this.tupleOf(e.t, s.names, s.e.tok);
    const x = this.spill(this.own(e).own ? this.own(e) : { ...e, stable: false }, 'parts');
    const ls = s.names.map((n, i) => {
      if (n.v === '_') return null;
      if (scope.names.has(n.v) || s.names.findIndex((m) => m.v === n.v) !== i)
        throw this.err('E053', `\`${n.v}\` already exists in this block`, n, { hint: 'pick another name' });
      const p = this.fld(x, i);
      const l = this.local(n.v, p.t, { mut: s.mut, owned: true, scope, at: n });
      l.isVar = s.mut;
      this.let_(l, heap(p.t) ? { op: 'take', e: p, t: p.t, own: true, fx: 0 } : p);
      return l;
    });
    this.pop();
    ls.forEach((l) => l && scope.names.set(l.name, { k: 'loc', l }));
  }
  tupleOf(t, names, tok) {
    if (t === T.err) throw quiet();
    if (!isTuple(t))
      throw this.err('E048', `this names ${names.length} parts, but the value is one ${show(t)}`, tok, {
        hint: 'only grouped values like `(1, "a")` can be taken apart',
      });
    if (t.fields.length !== names.length)
      throw this.err('E048', `this names ${names.length} parts, but ${show(t)} has ${t.fields.length}`, tok, {
        hint: 'use `_` for a part you do not need',
      });
  }
  mutPlace(ast, what = 'this') {
    const e = this.ex(ast);
    if (e.t === T.err) throw quiet();
    if (!e.place || e.temp)
      throw this.err('E054', `${what} can't be changed because it isn't stored anywhere`, ast.tok, {
        hint: 'put it in a `var` first',
      });
    if (e.op === 'comp' && e.sw.length > 1)
      throw this.err('E054', 'only one component can be assigned at a time', ast.tok, {
        hint: 'write `v.x = ...` and `v.y = ...` separately',
      });
    if (e.root?.temp)
      throw this.err('E054', 'this changes a temporary copy, so the change would be lost', ast.tok, {
        hint: 'store it in a `var` first',
      });
    this.markMut(e.root, ast.tok);
    return this.stab(e);
  }
  stab(e) {
    if (e.op === 'idx') {
      const a = this.stab(e.a);
      const i = e.i.op === 'const' || e.i.stable ? e.i : this.spill(e.i, 'i');
      return { ...e, a, i, fx: 0 };
    }
    if (e.op === 'fld' || e.op === 'comp') return { ...e, e: this.stab(e.e), fx: 0 };
    return e;
  }
  assign(s) {
    if (s.l.k === 'name' && !this.look(s.l.name) && !this.ck.consts.has(s.l.name))
      throw this.unknown(s.l.name, s.l.tok, { hint: `to create it, write \`var ${s.l.name} = ...\`` });
    const p = this.mutPlace(s.l, s.l.k === 'name' ? `\`${s.l.name}\`` : 'this');
    const plain = s.o === '=';
    if (p.op === 'loc') p.root.uses--;
    let v = this.ex(s.r, plain || (p.t.num && s.o.length === 2) ? p.t : undefined);
    if (!v || v.t === T.void) throw this.err('E052', "the right side doesn't give a value", s.r.tok);
    if (!plain) {
      const o = s.o.slice(0, -1);
      if (o === '+' && (p.t === T.str || p.t.k === 'arr') && v.t === p.t) {
        this.append(p, v, s.opTok);
        return;
      }
      v = this.binop(o, { ...p }, v, { file: s.tok.file, pos: s.tok.pos, end: s.r.tok.end }, p.t);
    }
    v = this.co(v, p.t, s.r.tok, 'the left side is');
    if (v.fx >= 2 && p.op !== 'loc' && !heap(p.t)) v = this.spill(v);
    if (heap(p.t)) {
      const l = this.local('new', p.t);
      this.let_(l, this.own(v));
      this.emit({ op: 'dropp', p });
      this.emit({ op: 'set', p, e: { op: 'loc', l, t: p.t, raw: true } });
    } else this.emit({ op: 'set', p, e: v });
  }
  append(p, v, tok) {
    if (p.root && v.root === p.root) v = this.spill(this.own(v));
    else v = this.borrow(v);
    if (p.t === T.str) this.emit({ op: 'ex', e: this.intr('str_append', [p, v], T.void, tok, 2) });
    else this.emit({ op: 'ex', e: this.callStd('__append', [p, v], tok) });
  }
  while_(s) {
    const lp = { id: ++this.ck.ids, depth: this.scopes.length, broke: false };
    this.loops.push(lp);
    const forever = s.c.k === 'bool' && s.c.v;
    const r = this.arm(() => {
      if (!forever) {
        this.push();
        let c = this.cond(s.c);
        if (this.top.owned.length) {
          const l = this.local('c', T.bool);
          this.let_(l, c);
          c = this.loc(l);
        }
        this.pop();
        this.emit({ op: 'if', c: { op: 'not', e: c, t: T.bool, fx: c.fx }, a: [{ op: 'br' }], b: null });
      }
      const b = this.arm(() => this.blockVal(s.body, false));
      this.closeArm(b);
      this.emit({ op: 'blk', body: b.blk });
    });
    this.closeArm(r);
    this.loops.pop();
    this.emit({ op: 'loop', body: r.blk });
    if (forever && !lp.broke) this.dead = true;
  }
  for_(s) {
    if (s.hi) {
      let [a, b] = this.seq([() => this.ex(s.e), () => this.ex(s.hi)]);
      const t = !a.t.lit ? a.t : !b.t.lit ? b.t : T.i32;
      if (!t.int || (b.t.lit && b.t !== T.ilit))
        throw this.err('E055', `a range needs whole numbers, but this is ${show(t.int ? b.t : t)}`, s.e.tok, {
          hint: 'convert with `i32(x)`',
        });
      a = this.co(a, t, s.e.tok);
      b = this.co(b, t, s.hi.tok, 'the range starts with');
      a = this.spill(a, 'lo');
      b = this.spill(b, 'hi');
      if (s.many) throw this.err('E055', 'a range gives one number at a time', s.v);
      if (s.by) {
        // Count the rounds first, so `continue` can never skip a step.
        const by = this.spill(this.co(this.ex(s.by, t), t, s.by.tok, 'the range is made of'), 'by');
        if (by.op === 'const' && by.v === 0n)
          throw this.err('E055', 'a step of 0 would never end', s.by.tok, {
            hint: 'use 1, 2, -1 or any other whole number',
          });
        const n = this.spill(this.callStd('__steps', [a, b, by, K(s.incl, T.bool)], s.tok), 'n');
        return this.loop(s, (body) => {
          const k = this.local('k', T.i32);
          const l = this.local(s.v.v, t, { at: s.v });
          l.loopVar = true;
          const at = {
            op: 'bin',
            o: '*',
            a: this.cast({ ...this.loc(k), stable: true }, t),
            b: by,
            t,
            fx: 0,
          };
          const r = body(() => {
            this.let_(l, { op: 'bin', o: '+', a, b: at, t, fx: 0, tok: s.tok });
            this.bind(s.v.v, { k: 'loc', l });
          });
          this.emit({ op: 'for', l: k, a: K(0n, T.i32), b: n, incl: false, body: r.blk });
        });
      }
      return this.loop(s, (body) => {
        const l = this.local(s.v.v, t, { at: s.v });
        l.loopVar = true;
        const r = body(() => this.bind(s.v.v, { k: 'loc', l }));
        this.emit({ op: 'for', l, a, b, incl: s.incl, body: r.blk });
      });
    }
    let e = this.ex(s.e);
    if (e.t === T.err) throw quiet();
    if (e.t.num)
      throw this.err('E055', "can't loop over a single number", s.e.tok, {
        hint: `write \`for ${s.v.v} in 0..${s.e.k === 'name' ? s.e.name : 'n'}\``,
      });
    if (e.t === T.str)
      throw this.err('E055', "can't loop over text directly", s.e.tok, {
        hint: 'use `.chars()` for letters or `.bytes()` for raw bytes',
      });
    if (isMap(e.t)) return this.forMap(s, e);
    if (e.t.k !== 'arr')
      throw this.err('E055', `can't loop over ${show(e.t)}`, s.e.tok, {
        hint: 'loops work on ranges like `0..10` and on lists',
      });
    e = e.own || !e.place ? this.spill(e, 'xs') : this.stab(e);
    const n = this.spill(this.intr('len', [e], T.i32), 'n');
    const el = e.t.el;
    if (s.many) this.tupleOf(el, s.many, s.v);
    this.loop(s, (body) => {
      const i = this.local(s.idx ? s.idx.v : 'i', T.i32, { at: s.idx || null });
      i.loopVar = true;
      const it = {
        op: 'idx',
        a: e,
        i: { ...this.loc(i), stable: true },
        t: el,
        place: true,
        root: e.root,
        fx: 0,
        safe: true,
      };
      i.uses = 0;
      const go = () =>
        body(() => {
          if (s.idx) this.bind(s.idx.v, { k: 'loc', l: i });
          if (s.many) s.many.forEach((q, k) => this.bindItem(q, this.fld(it, k)));
          else this.bindItem(s.v, it);
        });
      const r = this.freeze(e.root, 'a loop is going through it', go);
      this.emit({ op: 'for', l: i, a: K(0n, T.i32), b: n, incl: false, body: r.blk });
    });
  }
  // Name one item of a list: big values are only looked at, small ones are copied.
  bindItem(q, it) {
    if (q.v === '_') return;
    if (heap(it.t)) return this.bind(q.v, { k: 'alias', e: it, at: q });
    const l = this.local(q.v, it.t, { at: q });
    l.loopVar = l.fromList = true;
    this.let_(l, it);
    this.bind(q.v, { k: 'loc', l });
  }
  // for key, value in map
  forMap(s, e) {
    if (!s.idx || s.many)
      throw this.err('E055', 'a map gives a key and a value each time', s.v, {
        hint: 'write `for key, value in map { ... }`, or loop over `map.keys()`',
      });
    e = e.own || !e.place ? this.spill(e, 'm') : this.stab(e);
    const ks = this.fld(e, 0),
      vs = this.fld(e, 1);
    const n = this.spill(this.intr('len', [ks], T.i32), 'n');
    this.loop(s, (body) => {
      const i = this.local('i', T.i32);
      const at = (l) => ({
        op: 'idx',
        a: l,
        i: { ...this.loc(i), stable: true },
        t: l.t.el,
        place: true,
        root: e.root,
        fx: 0,
        safe: true,
      });
      const r = this.freeze(e.root, 'a loop is going through it', () =>
        body(() => {
          this.bindItem(s.idx, at(ks));
          this.bindItem(s.v, at(vs));
        }),
      );
      this.emit({ op: 'for', l: i, a: K(0n, T.i32), b: n, incl: false, body: r.blk });
    });
  }
  loop(s, build) {
    const lp = { id: ++this.ck.ids, depth: this.scopes.length };
    this.loops.push(lp);
    build((setup) => {
      const r = this.arm(() => {
        setup();
        return this.blockVal(s.body, false);
      });
      this.closeArm(r);
      return r;
    });
    this.loops.pop();
  }
  assert(s) {
    const src = this.ck.files.get(s.tok.file) || '';
    const text = src.slice(s.e.tok.pos, s.e.tok.end).replace(/\s+/g, ' ');
    let c,
      detail = null;
    if (s.e.k === 'bin' && ['==', '!=', '<', '<=', '>', '>='].includes(s.e.o)) {
      let [a, b] = this.seq([
        () => this.ex(s.e.a),
        ([l]) => this.ex(s.e.b, l.t.k === 'struct' || l.t.k === 'arr' ? l.t : undefined),
      ]);
      [a, b] = this.pair(a, b, s.e.tok);
      a = a.op === 'const' ? a : this.spill({ ...a, stable: false }, 'l');
      b = b.op === 'const' ? b : this.spill({ ...b, stable: false }, 'r');
      c = this.compare(s.e.o, a, b, s.e.tok);
      detail = [a, b];
    } else c = this.cond(s.e);
    if (c.t === T.err) return;
    const r = this.arm(() => {
      const sb = this.sb();
      this.sbLit(sb, `assertion failed: ${text}`);
      if (detail) {
        this.sbLit(sb, '\n  left:  ');
        this.fmt(sb, detail[0], null, true);
        this.sbLit(sb, '\n  right: ');
        this.fmt(sb, detail[1], null, true);
      }
      if (s.msg) {
        this.sbLit(sb, '\n  ');
        this.fmt(sb, this.ex(s.msg), null);
      }
      this.emit({ op: 'ex', e: this.intr('panic', [this.loc(sb)], T.void, s.tok, 1) });
    });
    this.closeArm(r);
    this.emit({ op: 'if', c: { op: 'not', e: c, t: T.bool, fx: c.fx }, a: r.blk, b: null });
  }

  // ---- text building ----
  sb() {
    const l = this.local('s', T.str, { owned: true, mut: true });
    l.temp = true;
    this.let_(l, { op: 'str', v: '', t: T.str, own: true });
    return l;
  }
  sbLit(l, s) {
    if (s)
      this.emit({
        op: 'ex',
        e: this.intr('str_append', [this.loc(l), { op: 'str', v: s, t: T.str }], T.void, null, 2),
      });
  }
  fmt(sb, e, spec, quoted) {
    const p = this.loc(sb);
    const t = e.t;
    const I = (n, ...a) => this.emit({ op: 'ex', e: this.intr(n, [p, ...a], T.void, null, 2) });
    if (t === T.err) throw quiet();
    if (spec) {
      const m = /^([<>])?(0)?(\d+)?(?:\.(\d+))?$/.exec(spec.s);
      if (!m)
        throw this.err('E056', `unknown format \`:${spec.s}\``, spec.tok, {
          hint: 'use `:.2` for decimals, `:>8` or `:<8` for width, or both: `:>8.2`',
        });
      if (m[3]) {
        const l0 = this.spill({ ...this.intr('len', [this.loc(sb)], T.i32), stable: false }, 'w');
        this.fmt(sb, e, m[4] ? { s: '.' + m[4], tok: spec.tok } : null);
        this.emit({
          op: 'ex',
          e: this.callStd('__pad', [
            p,
            l0,
            K(BigInt(m[3]), T.i32),
            K(m[1] === '<' || (!m[1] && !t.num && t !== T.str), T.bool),
            K(m[2] ? 48n : 32n, T.u8),
          ]),
        });
        return;
      }
      if (t.lit) e = this.dflt(e);
      if (!e.t.flt && !e.t.int && e.t.name !== 'Var')
        throw this.err('E056', `\`:.${m[4]}\` needs a number, but this is ${show(t)}`, spec.tok);
      if (e.t.name === 'Var') e = this.fld(this.borrowPlace(e), 0);
      return I('fmt_fix', this.cast(e, T.f64), K(BigInt(m[4]), T.i32));
    }
    if (t.lit) e = this.dflt(e, true);
    switch (e.t.k) {
      case 'str':
        if (quoted) this.emit({ op: 'ex', e: this.callStd('__quote', [p, this.borrow(e)]) });
        else if (e.own && e.op === 'take') I('str_append', this.borrow(e));
        else I('str_append', this.borrow(e));
        return;
      case 'bool':
        this.emit({
          op: 'if',
          c: e,
          a: [{ op: 'ex', e: this.intr('str_append', [p, { op: 'str', v: 'true', t: T.str }], T.void) }],
          b: [{ op: 'ex', e: this.intr('str_append', [p, { op: 'str', v: 'false', t: T.str }], T.void) }],
        });
        return;
      case 'i32':
      case 'i64':
        return I('fmt_int', this.cast(e, T.i64));
      case 'u8':
      case 'u32':
      case 'u64':
        return I('fmt_uint', this.cast(e, T.u64));
      case 'f32':
        return I('fmt_f32', e);
      case 'f64':
        return I('fmt_f64', e);
      case 'vec2':
      case 'vec3':
      case 'vec4': {
        const v = this.spill(e, 'v');
        this.sbLit(sb, e.t.k + '(');
        for (let i = 0; i < e.t.vec; i++) {
          if (i) this.sbLit(sb, ', ');
          this.fmt(sb, { op: 'comp', e: v, sw: [i], t: T.f32, fx: 0 });
        }
        this.sbLit(sb, ')');
        return;
      }
      case 'arr':
        this.emit({ op: 'ex', e: this.callStd('__fmt_list', [p, this.borrow(e)]) });
        return;
      case 'struct': {
        if (e.t.name === 'Var') return this.fmt(sb, this.fld(this.borrowPlace(e), 0));
        if (isMap(e.t)) return this.emit({ op: 'ex', e: this.callStd('__fmt_map', [p, this.borrow(e)]) });
        const st = e.t;
        const f = this.ck.synth(
          'fmt ' + st.key,
          [
            ['sb', T.str, 'mut'],
            ['v', st],
          ],
          T.void,
          (c, s, v) => {
            const lit = (x) =>
              c.emit({ op: 'ex', e: c.intr('str_append', [s, { op: 'str', v: x, t: T.str }], T.void) });
            if (!st.variants) {
              lit(isTuple(st) ? '(' : st.name + '(');
              st.fields.forEach((q, i) => {
                lit((i ? ', ' : '') + (isTuple(st) ? '' : q.name + ': '));
                c.fmtP(s, c.fld(v, i));
              });
              lit(')');
              return;
            }
            st.variants.forEach((q, i) => {
              const r = c.arm(() => {
                lit(q.name + (q.ts.length ? '(' : ''));
                q.slots.forEach((k, j) => {
                  if (j) lit(', ');
                  c.fmtP(s, c.fld(v, k));
                });
                if (q.ts.length) lit(')');
              });
              c.emit({
                op: 'if',
                c: { op: 'cmp', o: '==', a: c.fld(v, 0), b: K(BigInt(i), T.i32), t: T.bool, fx: 0 },
                a: r.blk,
                b: null,
              });
            });
          },
        );
        this.emit({ op: 'ex', e: this.call(f, [p, this.borrow(e)]) });
        return;
      }
    }
    throw this.err('E056', `can't turn ${show(t)} into text`, spec?.tok);
  }
  fmtP(s, e) {
    this.fmt(s.l, e, null, true);
  }
  borrowPlace(e) {
    return e.place ? e : this.spill(e);
  }
  text(parts, tok) {
    if (parts.length === 1 && 's' in parts[0])
      return { op: 'str', v: parts[0].s, t: T.str, own: true, fx: 0, stable: true };
    const vals = parts.map((p) => ('s' in p ? null : p));
    const l = this.sb();
    let k = 0;
    for (const p of parts) {
      if ('s' in p) {
        this.sbLit(l, p.s);
        continue;
      }
      const e = this.ex(p.e);
      if (!e || e.t === T.void) throw this.err('E052', "this doesn't give a value to show", p.e.tok);
      this.fmt(l, e, p.fmt ? { s: p.fmt, tok: p.e.tok } : null);
      k++;
    }
    return { op: 'take', e: this.loc(l), t: T.str, own: true, fx: 0 };
  }

  // ---- small IR builders ----
  intr(n, args, t, tok, fx) {
    return { op: 'intr', n, args, t, tok, fx: fx ?? fxOf(...args), own: heap(t) };
  }
  call(f, args, tok) {
    const m = f.params.some((p) => p.mode === 'mut');
    return { op: 'call', f, args, t: f.ret, fx: m ? 2 : 1, own: heap(f.ret), tok };
  }
  callStd(name, args, tok) {
    const r = this.resolveCall(
      this.ck.fns.get(name).filter((d) => d.std),
      name,
      args.map((e) => ({ e, pre: true, mut: true })),
      tok || this.f.decl?.at,
      undefined,
    );
    return r;
  }
  fld(e, i) {
    return { op: 'fld', e, i, t: e.t.fields[i].t, place: e.place, root: e.root, fx: e.fx, stable: e.stable };
  }
  cast(e, t) {
    if (e.t === t) return e;
    if (e.op === 'const')
      return K(
        t.flt
          ? t === T.f32
            ? Math.fround(Number(e.v))
            : Number(e.v)
          : typeof e.v === 'bigint'
            ? wrap(e.v, t)
            : BigInt(Math.trunc(e.v)),
        t,
      );
    return { op: 'cast', e, t, fx: e.fx };
  }
  f32(e) {
    return e.t.lit ? this.co(e, T.f32) : e;
  }
  // Give a literal its default type.
  dflt(e) {
    if (e.t === T.ilit) return this.co(e, RANGE.i32[0] <= e.v && e.v <= RANGE.i32[1] ? T.i32 : T.i64);
    if (e.t === T.flit) return this.co(e, this.ad ? this.ck.varT() : T.f32);
    return e;
  }
  // Convert to an expected type, or explain why not.
  co(e, t, tok, why) {
    if (e.t === t || e.t === T.never || t === T.err) return e;
    if (e.t === T.err) throw quiet();
    if (e.t.lit) {
      if (t.name === 'Var') return this.callStd('__const', [K(Math.fround(Number(e.v)), T.f32)], tok);
      if (t.flt) return K(t === T.f32 ? Math.fround(Number(e.v)) : Number(e.v), t);
      if (t.int && e.t === T.ilit) {
        const [lo, hi] = RANGE[t.k];
        if (e.v < lo || e.v > hi)
          throw this.err('E057', `${e.v} doesn't fit in ${t.k}`, tok, {
            hint: `${t.k} goes from ${lo} to ${hi}`,
          });
        return K(e.v, t);
      }
    }
    let hint, f;
    const src = tok && this.ck.files.get(tok.file)?.slice(tok.pos, tok.end);
    const short = src && src.length < 40 && !src.includes('\n');
    if ((e.t.num && t.num) || (e.t.lit && t.num)) {
      hint = short ? `convert it: \`${t.k}(${src})\`` : `convert it with \`${t.k}(...)\``;
      if (short) f = fix(tok, `${t.k}(${src})`);
    } else if (t === T.str) {
      hint = short ? `turn it into text: \`"{${src}}"\`` : 'turn it into text with `str(...)`';
      if (short && !src.includes('"')) f = fix(tok, `"{${src}}"`);
    } else if (e.t.name === 'Option' && e.t.args[0] === t)
      hint = short
        ? `it may be missing: use \`${src} ?? fallback\` or \`match\``
        : 'it may be missing: use `?? fallback` or `match`';
    else if (t.name === 'Option' && fits(e.t, t.args[0]) >= 0)
      hint = short ? `wrap it: \`Some(${src})\`` : 'wrap it in `Some(...)`';
    else if (t.vec && e.t.num) hint = `write \`${t.k}(${short ? src : '...'})\``;
    throw this.err('E101', `expected ${show(t)}, but this is ${show(e.t)}`, tok, {
      hint,
      fix: f,
      note: why ? `${why} ${show(t)}` : undefined,
    });
  }

  // ---- operators ----
  pair(a, b, tok) {
    if (a.t === T.err || b.t === T.err) throw quiet();
    if (a.t.lit && b.t.lit) {
      if (a.t === b.t) return [a, b];
      return [
        { ...a, v: Number(a.v), t: T.flit },
        { ...b, v: Number(b.v), t: T.flit },
      ];
    }
    if (a.t.lit && fits(a.t, b.t) >= 0) return [this.co(a, b.t, tok), b];
    if (b.t.lit && fits(b.t, a.t) >= 0) return [a, this.co(b, a.t, tok)];
    return [a, b];
  }
  binop(o, a, b, tok, exp) {
    if (a.t === T.err || b.t === T.err) throw quiet();
    if (a.t.k === 'struct' || b.t.k === 'struct') {
      const c = this.ck.fns.get('op' + o);
      if (c) {
        const r = this.resolveCall(
          c,
          `op ${o}`,
          [
            { e: a, pre: true },
            { e: b, pre: true },
          ],
          tok,
          undefined,
          true,
        );
        if (r) return r;
      }
      throw this.err('E102', `\`${o}\` doesn't work between ${show(a.t)} and ${show(b.t)}`, tok, {
        hint: `you can define it: \`op ${o}(a: ${show(a.t)}, b: ${show(b.t)}) -> ... { }\``,
      });
    }
    if (a.t.lit && b.t.lit) return this.fold(o, a, b, tok, exp);
    if (o === '+' && a.t === T.str && b.t === T.str) {
      const l = this.sb();
      if (a.own) {
        this.blk.pop();
        this.let_(l, a);
      } else this.append(this.loc(l), a, tok);
      this.append(this.loc(l), b, tok);
      return { op: 'take', e: this.loc(l), t: T.str, own: true, fx: 0 };
    }
    if (o === '+' && a.t.k === 'arr' && a.t === b.t) {
      const l = this.local('c', a.t, { owned: true, mut: true });
      l.temp = true;
      this.let_(l, this.own(a));
      this.append(this.loc(l), b, tok);
      return { op: 'take', e: this.loc(l), t: a.t, own: true, fx: 0 };
    }
    if (a.t.vec || b.t.vec) {
      if (!'+-*/'.includes(o))
        throw this.err('E102', `\`${o}\` doesn't work on ${show(a.t.vec ? a.t : b.t)}`, tok);
      const t = a.t.vec ? a.t : b.t;
      if (a.t.lit) a = this.co(a, T.f32);
      if (b.t.lit) b = this.co(b, T.f32);
      if ((a.t === t || a.t === T.f32) && (b.t === t || b.t === T.f32))
        return { op: 'bin', o, a, b, t, fx: fxOf(a, b), tok };
      throw this.mix(o, a, b, tok);
    }
    if (o === '<<' || o === '>>') {
      if (a.t.lit) a = this.dflt(a);
      if (!a.t.int || !b.t.int) throw this.mix(o, a, b, tok);
      b = b.t.lit ? this.co(b, a.t, tok) : this.cast(b, a.t);
      return { op: 'bin', o, a, b, t: a.t, fx: fxOf(a, b), tok };
    }
    [a, b] = this.pair(a, b, tok);
    if (a.t !== b.t || !a.t.num) {
      if (a.t === T.bool && b.t === T.bool && '|&^'.includes(o))
        return o === '^'
          ? { op: 'cmp', o: '!=', a, b, t: T.bool, fx: fxOf(a, b) }
          : { op: o === '|' ? 'or' : 'and', a, b, t: T.bool, fx: fxOf(a, b) };
      throw this.mix(o, a, b, tok);
    }
    if ('|&^'.includes(o) && !a.t.int)
      throw this.err('E102', `\`${o}\` needs whole numbers, but this is ${show(a.t)}`, tok);
    if (o === '%' && a.t.flt)
      return this.resolveCall(
        this.ck.fns.get('mod'),
        'mod',
        [
          { e: a, pre: true },
          { e: b, pre: true },
        ],
        tok,
      );
    if ((o === '/' || o === '%') && b.op === 'const' && b.v === 0n)
      throw this.err('E058', 'this divides by zero', tok);
    return { op: 'bin', o, a, b, t: a.t, fx: fxOf(a, b), tok };
  }
  mix(o, a, b, tok) {
    let hint;
    if (a.t.num && b.t.num) {
      const to = a.t.flt ? a.t : b.t.flt ? b.t : a.t.bits >= b.t.bits ? a.t : b.t;
      hint = `Curtain never converts silently; pick one type, for example \`${to.k}(...)\` around the ${a.t === to ? 'right' : 'left'} side`;
    } else if (o === '+' && (a.t === T.str || b.t === T.str))
      hint = 'put the value inside the text: `"total: {x}"`';
    else if (a.t.name === 'Option' || b.t.name === 'Option')
      hint = 'one side may be missing: use `?? fallback` first';
    return this.err('E102', `can't use \`${o}\` between ${show(a.t)} and ${show(b.t)}`, tok, { hint });
  }
  fold(o, a, b, tok, exp) {
    const f =
      a.t === T.flit || b.t === T.flit || (o === '/' && exp && (exp.flt || exp.name === 'Var' || exp.vec));
    if (f) {
      const x = Number(a.v),
        y = Number(b.v);
      const v = { '+': x + y, '-': x - y, '*': x * y, '/': x / y, '%': x - y * Math.floor(x / y) }[o];
      if (v === undefined) throw this.err('E102', `\`${o}\` needs whole numbers`, tok);
      return K(v, T.flit);
    }
    const x = a.v,
      y = b.v;
    if ((o === '/' || o === '%') && y === 0n) throw this.err('E058', 'this divides by zero', tok);
    return K(
      {
        '+': () => x + y,
        '-': () => x - y,
        '*': () => x * y,
        '/': () => x / y,
        '%': () => x % y,
        '|': () => x | y,
        '&': () => x & y,
        '^': () => x ^ y,
        '<<': () => x << y,
        '>>': () => x >> y,
      }[o](),
      T.ilit,
    );
  }
  eq(a, b, tok) {
    const t = a.t;
    const base = { t: T.bool, fx: fxOf(a, b) };
    if (t.num || t === T.bool) return { op: 'cmp', o: '==', a, b, ...base };
    if (t.vec) {
      const x = this.spill(a),
        y = this.spill(b);
      let r = null;
      for (let i = 0; i < t.vec; i++) {
        const c = {
          op: 'cmp',
          o: '==',
          a: { op: 'comp', e: x, sw: [i], t: T.f32, fx: 0 },
          b: { op: 'comp', e: y, sw: [i], t: T.f32, fx: 0 },
          t: T.bool,
          fx: 0,
        };
        r = r ? { op: 'and', a: r, b: c, t: T.bool, fx: 0 } : c;
      }
      return r;
    }
    if (t === T.str) return this.intr('str_eq', [this.borrow(a), this.borrow(b)], T.bool);
    if (t.k === 'arr') return this.callStd('__eq_list', [this.borrow(a), this.borrow(b)], tok);
    if (isMap(t)) return this.callStd('__eq_map', [this.borrow(a), this.borrow(b)], tok);
    if (t.k === 'struct') {
      const f = this.ck.synth(
        'eq ' + t.key,
        [
          ['a', t],
          ['b', t],
        ],
        T.bool,
        (c, x, y) => {
          t.fields.forEach((_, i) => {
            const r = c.arm(() => {
              c.ret(K(false, T.bool));
            });
            c.emit({
              op: 'if',
              c: { op: 'not', e: c.eq(c.fld(x, i), c.fld(y, i)), t: T.bool, fx: 0 },
              a: r.blk,
              b: null,
            });
          });
          return K(true, T.bool);
        },
      );
      return this.call(f, [this.borrow(a), this.borrow(b)]);
    }
    throw this.err('E102', `can't compare ${show(t)}`, tok);
  }
  compare(o, a, b, tok) {
    [a, b] = this.pair(a, b, tok);
    if (a.t.name === 'Var' || b.t.name === 'Var') {
      a = a.t.name === 'Var' ? this.fld(this.borrowPlace(a), 0) : a;
      b = b.t.name === 'Var' ? this.fld(this.borrowPlace(b), 0) : b;
      [a, b] = this.pair(a, b, tok);
    }
    if (a.t.lit && b.t.lit) {
      const r = {
        '==': a.v == b.v,
        '!=': a.v != b.v,
        '<': a.v < b.v,
        '<=': a.v <= b.v,
        '>': a.v > b.v,
        '>=': a.v >= b.v,
      }[o];
      return K(r, T.bool);
    }
    if (a.t !== b.t) throw this.mix(o, a, b, tok);
    if (o === '==') return this.eq(a, b, tok);
    if (o === '!=') {
      if (a.t.num || a.t === T.bool) return { op: 'cmp', o, a, b, t: T.bool, fx: fxOf(a, b) };
      const e = this.eq(a, b, tok);
      return { op: 'not', e, t: T.bool, fx: e.fx };
    }
    if (a.t === T.str)
      return {
        op: 'cmp',
        o,
        a: this.intr('str_cmp', [this.borrow(a), this.borrow(b)], T.i32),
        b: K(0n, T.i32),
        t: T.bool,
        fx: 0,
      };
    if (isTuple(a.t))
      return { op: 'cmp', o, a: this.order(a, b, tok), b: K(0n, T.i32), t: T.bool, fx: fxOf(a, b) };
    if (!a.t.num)
      throw this.err('E102', `can't order ${show(a.t)} with \`${o}\``, tok, {
        hint:
          a.t.k === 'struct' ? 'compare one of its fields, or sort with `sort_key(|x| x.field)`' : undefined,
      });
    return { op: 'cmp', o, a, b, t: T.bool, fx: fxOf(a, b) };
  }

  // -1, 0 or 1: the first part that differs decides.
  order(a, b, tok) {
    const t = a.t;
    const f = this.ck.synth(
      'order ' + t.key,
      [
        ['a', t],
        ['b', t],
      ],
      T.i32,
      (c, x, y) => {
        t.fields.forEach((_, i) => {
          const p = c.fld(x, i),
            q = c.fld(y, i);
          for (const [o, v] of [
            ['<', -1n],
            ['>', 1n],
          ]) {
            const r = c.arm(() => c.ret(K(v, T.i32)));
            c.emit({ op: 'if', c: c.compare(o, p, q, tok), a: r.blk, b: null });
          }
        });
        return K(0n, T.i32);
      },
    );
    return this.call(f, [this.borrow(a), this.borrow(b)]);
  }

  // ---- expressions ----
  unknown(name, tok, extra) {
    if (this.ck.lost.has(name)) return quiet();
    const names = [];
    for (let c = this; c; c = c.parent) for (const s of c.scopes) names.push(...s.names.keys());
    const s = closest(name, [
      ...names,
      ...this.ck.consts.keys(),
      ...[...this.ck.fns.keys()].filter((n) => !n.startsWith('_') && !n.startsWith('op')),
      ...Object.keys(BUILTINS),
      ...this.ck.variants.keys(),
    ]);
    const alias = {
      null: 'None',
      nil: 'None',
      None_: 'None',
      True: 'true',
      False: 'false',
      self: 'the first parameter',
    }[name];
    return this.err(
      'E100',
      `there is nothing called \`${name}\` here`,
      tok,
      alias
        ? { hint: `Curtain uses \`${alias}\`` }
        : s
          ? { hint: `did you mean \`${s}\`?`, fix: fix(tok, s) }
          : extra || {},
    );
  }
  ex(a, exp) {
    const tok = a.tok;
    switch (a.k) {
      case 'int':
        if (exp && fits(T.ilit, exp) >= 0) return this.co(K(a.v, T.ilit), exp, tok);
        return a.byte ? K(a.v, T.u8) : K(a.v, T.ilit);
      case 'float':
        if (exp && fits(T.flit, exp) >= 0) return this.co(K(a.v, T.flit), exp, tok);
        return K(a.v, T.flit);
      case 'bool':
        return K(a.v, T.bool);
      case 'str':
        return this.text(a.parts, tok);
      case 'name':
        return this.name(a, exp);
      case 'array':
        return this.array(a, exp);
      case 'un': {
        if (a.o === '-' && (a.e.k === 'int' || a.e.k === 'float'))
          return this.ex({ ...a.e, v: -a.e.v, tok, byte: false }, exp);
        const e = this.ex(a.e, a.o === '-' ? exp : undefined);
        if (e.t === T.err) throw quiet();
        if (a.o === '!') {
          if (e.t !== T.bool)
            throw this.err('E045', `\`!\` needs true or false, but this is ${show(e.t)}`, tok);
          return e.op === 'const' ? K(!e.v, T.bool) : { op: 'not', e, t: T.bool, fx: e.fx };
        }
        if (e.op === 'const' && e.t.num) return K(-e.v, e.t);
        if (e.t.k === 'struct') {
          if (e.t.name === 'Var') return this.binop('-', K(0, T.flit), e, tok);
          const c = this.ck.fns.get('op-')?.filter((d) => d.params.length === 1);
          if (c?.length) return this.resolveCall(c, 'op -', [{ e, pre: true }], tok);
        }
        if (!e.t.vec && !(e.t.num && (e.t.flt || e.t.signed)))
          throw this.err('E102', `can't negate ${show(e.t)}`, tok);
        return { op: 'neg', e, t: e.t, fx: e.fx, tok };
      }
      case 'bin':
        return this.bin(a, exp);
      case 'field':
        return this.field(a, exp);
      case 'index': {
        let [e, i] = this.seq([
          () => {
            const x = this.ex(a.e);
            return x.own ? this.spill(x) : x.place ? x : this.spill(x);
          },
          () => this.ex(a.i),
        ]);
        if (e.t === T.err || i.t === T.err) throw quiet();
        if (e.t.name === 'Map')
          throw this.err('E059', 'maps are read with `.get(key)`', tok, {
            hint: 'it returns an optional value: `m.get(key) ?? fallback`',
          });
        if (e.t !== T.str && e.t.k !== 'arr')
          throw this.err('E059', `can't index into ${show(e.t)}`, tok, {
            hint: e.t.vec ? 'use `.x`, `.y`, `.z`, `.w`' : undefined,
          });
        if (!i.t.int)
          throw this.err('E059', `an index must be a whole number, but this is ${show(i.t)}`, a.i.tok, {
            hint: 'convert it with `i32(...)`',
          });
        i = i.t.lit ? this.co(i, T.i32, a.i.tok) : this.cast(i, T.i32);
        if (i.op === 'const' && i.v < 0n)
          throw this.err('E059', "an index can't be negative", a.i.tok, {
            hint: 'for the last item use `.last()`',
          });
        return {
          op: 'idx',
          a: e,
          i,
          t: e.t === T.str ? T.u8 : e.t.el,
          place: e.t !== T.str,
          root: e.root,
          fx: Math.max(e.fx, i.fx),
          tok,
        };
      }
      case 'slice': {
        const [e, lo, hi] = this.seq([
          () => this.borrow(this.ex(a.e)),
          () => (a.lo ? this.toI32(this.ex(a.lo), a.lo.tok) : K(0n, T.i32)),
          () => (a.hi ? this.toI32(this.ex(a.hi), a.hi.tok) : null),
        ]);
        if (e.t !== T.str && e.t.k !== 'arr')
          throw this.err('E059', `can't take a slice of ${show(e.t)}`, tok);
        let h = hi || this.intr('len', [e], T.i32);
        if (a.inc && hi) h = this.binop('+', h, K(1n, T.i32), tok);
        if (e.t !== T.str && heap(e.t.el)) return this.callStd('__slice', [e, lo, h], tok);
        return this.intr('slice', [e, lo, h], e.t, tok);
      }
      case 'if': {
        const v = this.ifx(a, true, exp);
        if (!v) throw this.err('E052', "this `if` doesn't give a value", tok);
        return v;
      }
      case 'match': {
        const v = this.match(a, true, exp);
        if (!v) throw this.err('E052', "this `match` doesn't give a value", tok);
        return v;
      }
      case 'blockx': {
        const v = this.choose([{ body: () => this.blockVal(a.body, true, exp) }], true, exp, tok);
        return v || { op: 'const', v: 0, t: T.void, fx: 0 };
      }
      case 'try':
        return this.try_(a, exp);
      case 'lambda':
        throw this.err('E060', 'a lambda can only be passed directly to a function', tok, {
          hint: 'for something reusable, declare it with `fn`',
        });
      case 'call':
        return this.callx(a, exp);
    }
    throw new Error('ex ' + a.k);
  }
  toI32(e, tok) {
    if (!e.t.int) throw this.err('E059', `this must be a whole number, but it is ${show(e.t)}`, tok);
    return e.t.lit ? this.co(e, T.i32, tok) : this.cast(e, T.i32);
  }
  name(a, exp) {
    const b = this.look(a.name);
    if (b) {
      if (b.k === 'loc') {
        if (b.l.t === T.err) throw quiet();
        return this.loc(b.l);
      }
      if (b.k === 'alias') {
        if (b.e.root) b.e.root.uses++;
        return { ...b.e, stable: true };
      }
      throw this.err('E060', `\`${a.name}\` is a function; call it as \`${a.name}(...)\``, a.tok);
    }
    const c = this.ck.consts.get(a.name);
    if (c) {
      const g = this.ck.constInfo(c);
      this.ck.noteUse(this.decl, c, a.tok);
      if (g.inline) return { ...g.inline, own: heap(g.t) };
      return { op: 'glob', g, t: g.t, place: true, root: g, fx: 0, stable: !g.mut };
    }
    if (this.ck.variants.has(a.name)) return this.variant(a.name, null, [], a.tok, exp);
    if (this.ck.fns.has(a.name) || BUILTINS[a.name])
      throw this.err('E060', `\`${a.name}\` is a function; call it as \`${a.name}(...)\``, a.tok);
    throw this.unknown(a.name, a.tok);
  }
  array(a, exp) {
    let el = exp?.k === 'arr' ? exp.el : null;
    if (!a.els.length) {
      if (!el)
        throw this.err('E061', "can't tell what this empty list will hold", a.tok, {
          hint: 'say it: `var xs: [i32] = []`',
        });
      return { op: 'list', els: [], t: arr(el), own: true, fx: 0 };
    }
    let es = this.seq(
      a.els.map((x) => () => {
        const e = this.ex(x, el || undefined);
        if (!e || e.t === T.void) throw this.err('E052', "this doesn't give a value", x.tok);
        return e.own || !heap(e.t) ? e : { ...this.own(e), stable: e.stable };
      }),
    );
    if (!el) {
      el =
        es.map((e) => e.t).find((t) => !t.lit) ||
        (es.some((e) => e.t === T.flit)
          ? this.ad
            ? this.ck.varT()
            : T.f32
          : es.every((e) => e.v >= RANGE.i32[0] && e.v <= RANGE.i32[1])
            ? T.i32
            : T.i64);
    }
    es = es.map((e, i) => this.co(e, el, a.els[i].tok, 'this list holds'));
    return { op: 'list', els: es, t: arr(el), own: true, fx: fxOf(...es) };
  }
  bin(a, exp) {
    const o = a.o,
      tok = a.tok;
    if (o === '&&' || o === '||') {
      const chk = (e, x) => {
        if (e.t === T.err) throw quiet();
        if (e.t !== T.bool)
          throw this.err(
            'E045',
            `\`${o}\` needs true or false on both sides, but this is ${show(e.t)}`,
            x.tok,
          );
        return e;
      };
      const l = chk(this.ex(a.a), a.a);
      const r = this.arm(() => chk(this.ex(a.b), a.b));
      if (!r.blk.length && !r.sc.owned.length)
        return { op: o === '&&' ? 'and' : 'or', a: l, b: r.v, t: T.bool, fx: fxOf(l, r.v) };
      const d = this.local('b', T.bool);
      this.let_(d, l);
      this.closeArm(r, d);
      const c = this.loc(d);
      this.emit({ op: 'if', c: o === '&&' ? c : { op: 'not', e: c, t: T.bool, fx: 0 }, a: r.blk, b: null });
      return { ...this.loc(d), stable: true };
    }
    if (o === '??') {
      if (!exp && this.vague(a.a)) {
        exp = this.peekType(a.b);
        if (exp?.lit) exp = exp === T.ilit ? T.i32 : T.f32;
      }
      const e = this.ex(a.a, this.hope(a.a, exp));
      if (e.t === T.err) throw quiet();
      const res = e.t.name === 'Result';
      if (e.t.name !== 'Option' && !res)
        throw this.err(
          'E062',
          `\`??\` needs an optional value on the left, but this is ${show(e.t)}`,
          a.a.tok,
          { hint: 'this can never be missing, so remove the `??`' },
        );
      const s = e.place && !e.own ? this.stab(e) : this.spill(e);
      const el = e.t.args[0];
      const good = res ? 0 : 1;
      return this.choose(
        [
          {
            c: () => ({ op: 'cmp', o: '==', a: this.fld(s, 0), b: K(BigInt(good), T.i32), t: T.bool, fx: 0 }),
            body: () => {
              const p = this.fld(s, s.t.variants[good].slots[0]);
              return e.own && heap(el) ? { op: 'take', e: p, t: el, own: true, fx: 0 } : p;
            },
          },
          { body: () => this.ex(a.b, el), tok: a.b.tok },
        ],
        true,
        el,
        tok,
      );
    }
    const cmp = ['==', '!=', '<', '<=', '>', '>='].includes(o);
    const pe = !cmp && exp && (exp.num || exp.name === 'Var') ? exp : undefined;
    const [l, r] = this.seq([
      (p) => this.ex(a.a, a.a.k === 'bin' ? pe : undefined),
      ([p]) =>
        this.ex(a.b, cmp && (p.t.k === 'struct' || p.t.k === 'arr') ? p.t : a.b.k === 'bin' ? pe : undefined),
    ]);
    if (!l || !r || l.t === T.void || r.t === T.void)
      throw this.err('E052', "one side doesn't give a value", tok);
    return cmp ? this.compare(o, l, r, tok) : this.binop(o, l, r, tok, exp);
  }
  field(a, exp) {
    if (a.e.k === 'name' && !this.look(a.e.name) && !this.ck.consts.has(a.e.name)) {
      const d = this.ck.types.get(a.e.name);
      if (d?.k === 'enum') {
        this.ck.noteUse(this.decl, d, a.e.tok);
        return this.variant(a.name, d, [], a.at, exp);
      }
    }
    let e = this.ex(a.e);
    if (e.t === T.err) throw quiet();
    if (e.own) e = this.spill(e);
    if (e.t.vec) {
      const set = 'xyzw'.includes(a.name[0]) ? 'xyzw' : 'rgba';
      const sw = [...a.name].map((c) => set.indexOf(c));
      if (sw.some((i) => i < 0 || i >= e.t.vec) || sw.length > 4)
        throw this.err('E063', `${show(e.t)} has no \`.${a.name}\``, a.at, {
          hint: `it has ${[...'xyzw']
            .slice(0, e.t.vec)
            .map((c) => '.' + c)
            .join(' ')}${this.ck.fns.has(a.name) ? `; to call the function write \`.${a.name}()\`` : ''}`,
        });
      return {
        op: 'comp',
        e,
        sw,
        t: sw.length === 1 ? T.f32 : vecT(sw.length),
        place: e.place,
        root: e.root,
        fx: e.fx,
        stable: e.stable,
      };
    }
    if (e.t.k === 'struct' && !e.t.variants) {
      const i = e.t.fields.findIndex((f) => f.name === a.name);
      if (i >= 0) {
        if (e.t.decl) this.ck.noteUse(this.decl, e.t.decl, a.at);
        return this.fld(e, i);
      }
      const s = closest(
        a.name,
        e.t.fields.map((f) => f.name),
      );
      throw this.err(
        'E063',
        `${show(e.t)} has no field \`${a.name}\``,
        a.at,
        s
          ? { hint: `did you mean \`${s}\`?`, fix: fix(a.at, s) }
          : {
              hint: this.ck.fns.has(a.name)
                ? `\`${a.name}\` is a function: write \`.${a.name}()\``
                : `its fields are: ${e.t.fields.map((f) => f.name).join(', ')}`,
            },
      );
    }
    if (this.ck.fns.has(a.name) || BUILTINS[a.name])
      throw this.err('E063', `\`${a.name}\` is a function, so it needs \`()\``, a.at, {
        hint: `write \`.${a.name}()\``,
        fix: fix(a.at, a.name + '()'),
      });
    throw this.err('E063', `${show(e.t)} has no field \`${a.name}\``, a.at, {
      hint: e.t.variants ? 'use `match` to look inside an enum' : undefined,
    });
  }
  variant(name, d, args, tok, exp) {
    const l = this.ck.variants.get(name)?.filter((x) => !d || x.d === d) || [];
    if (!l.length) {
      const s = closest(
        name,
        d.variants.map((v) => v.name),
      );
      throw this.err(
        'E047',
        `${d.name} has no variant \`${name}\``,
        tok,
        s
          ? { hint: `did you mean \`${s}\`?`, fix: fix(tok, s) }
          : { hint: `it has: ${d.variants.map((v) => v.name).join(', ')}` },
      );
    }
    const { d: en, i, v } = l.find((x) => exp?.decl === x.d) || l[0];
    this.ck.noteUse(this.decl, en, tok);
    if (args.length !== v.types.length)
      throw this.err(
        'E048',
        `\`${name}\` holds ${v.types.length} value${v.types.length === 1 ? '' : 's'}, but got ${args.length}`,
        tok,
        {
          hint: v.types.length
            ? `write \`${name}(${v.types.map(typeText).join(', ')})\``
            : `write just \`${name}\``,
        },
      );
    const env = { tv: new Map(), tps: en.tps, ad: this.ad };
    if (exp?.decl === en) en.tps.forEach((n, k) => env.tv.set(n, exp.args[k]));
    const es = this.seq(
      args.map((x, k) => () => {
        let w;
        try {
          w = this.ck.resolve(v.types[k], env);
        } catch {
          w = undefined;
        }
        const e = x.pre || this.ex(x.e, w);
        if (this.ck.unify(v.types[k], e.t, env) < 0)
          throw this.err(
            'E101',
            `\`${name}\` expects ${w ? show(w) : typeText(v.types[k])}, but this is ${show(e.t)}`,
            x.e?.tok || tok,
          );
        return heap(e.t) ? this.own(e) : e;
      }),
    );
    this.ck.settle(env, en.tps);
    const un = en.tps.find((n) => !env.tv.has(n));
    if (un)
      throw this.err('E061', `can't tell the full type of \`${name}\` here`, tok, {
        hint: `say it: \`let x: ${en.name === 'Option' ? 'i32?' : en.name + '<...>'} = ${name}\``,
      });
    const st = this.ck.inst(
      en,
      en.tps.map((n) => env.tv.get(n)),
      this.ad && !en.rawAd,
    );
    const iv = st.variants[i];
    const fs = new Array(st.fields.length).fill(null);
    fs[0] = K(BigInt(i), T.i32);
    es.forEach((e, k) => {
      fs[iv.slots[k]] = this.co(e, iv.ts[k], args[k].e?.tok || tok);
    });
    return { op: 'mk', args: fs, t: st, own: heap(st), fx: fxOf(...es) };
  }
  // What a call should give when its result goes through `?` or `??`, so generics can be worked out.
  hope(ast, exp) {
    if (!exp || exp.lit || ast.k !== 'call' || ast.f.k !== 'name') return undefined;
    this.ck.auto(ast.f.name);
    const n =
      BUILTINS[ast.f.name]?.gives || this.ck.fns.get(ast.f.name)?.find((d) => d.tps.length)?.ret?.name;
    return n === 'Option' || n === 'Result' ? this.ck.inst(this.ck.types.get(n), [exp]) : undefined;
  }
  // Does this call leave its result type open, like `from_json(text)`?
  vague(ast) {
    if (ast.k !== 'call' || ast.f.k !== 'name' || ast.self) return false;
    this.ck.auto(ast.f.name);
    const d = this.ck.fns.get(ast.f.name)?.find((x) => x.tps.length);
    const tv = new Map();
    return !!d && d.tps.some((n) => d.params.every((p) => freeVar(p.type, { tps: [n], tv }) !== n));
  }
  try_(a, exp) {
    const e = this.ex(a.e, this.hope(a.e, exp));
    const n = e.t.name;
    if (n !== 'Option' && n !== 'Result')
      throw this.err('E064', `\`?\` needs an optional value or a Result, but this is ${show(e.t)}`, a.tok);
    const r = this.f.ret;
    if (!r || r.name !== n)
      throw this.err(
        'E064',
        `\`?\` can only be used in a function that returns ${n === 'Option' ? 'an optional value like `i32?`' : 'a Result'}`,
        a.tok,
        { hint: 'use `match` or `??` here instead' },
      );
    const s = this.spill(e.own ? e : { ...e, stable: false });
    const ok = n === 'Option' ? 1 : 0;
    const q = this.arm(() => {
      if (n === 'Option') this.ret(this.variant('None', null, [], a.tok, r), a.tok);
      else {
        const p = this.fld(s, s.t.variants[1].slots[0]);
        this.ret(
          this.variant('Err', null, [{ pre: { op: 'take', e: p, t: T.str, own: true, fx: 0 } }], a.tok, r),
          a.tok,
        );
      }
    });
    this.emit({
      op: 'if',
      c: { op: 'cmp', o: '!=', a: this.fld(s, 0), b: K(BigInt(ok), T.i32), t: T.bool, fx: 0 },
      a: q.blk,
      b: null,
    });
    const p = this.fld(s, s.t.variants[ok].slots[0]);
    return heap(p.t) ? { op: 'take', e: p, t: p.t, own: true, fx: 0 } : p;
  }

  // ---- calls ----
  callx(a, exp) {
    if (a.f.k !== 'name') throw this.err('E060', 'only named functions can be called', a.f.tok);
    const name = a.f.name,
      tok = a.f.tok;
    const args = a.args.slice();
    if (a.self) {
      if (a.self.k === 'name' && !this.look(a.self.name) && !this.ck.consts.has(a.self.name)) {
        const d = this.ck.types.get(a.self.name);
        if (d?.k === 'enum') {
          this.ck.noteUse(this.decl, d, a.self.tok);
          return this.variant(name, d, args, tok, exp);
        }
        if (d)
          throw this.err(
            'E060',
            `\`${a.self.name}\` is a type, so it has no functions of its own`,
            a.self.tok,
            { hint: `create one with \`${a.self.name}(...)\`` },
          );
      }
      if (name === 'with' && args.length && args.every((x) => x.name) && !this.ck.fns.has('with'))
        return this.with_(a, args);
      args.unshift({ e: a.self, self: true, mut: true });
    } else {
      const b = this.look(name);
      if (b) {
        if (b.k !== 'lam') throw this.err('E060', `\`${name}\` is a value, not a function`, tok);
        const ps = b.lam.ps;
        if (ps.length !== args.length)
          throw this.err(
            'E065',
            `\`${name}\` takes ${ps.length} value${ps.length === 1 ? '' : 's'}, but got ${args.length}`,
            tok,
          );
        const es = this.seq(
          args.map((x, i) => () => {
            if (!b.lam.muts[i]) return this.borrow(this.co(this.ex(x.e, ps[i]), ps[i], x.e.tok));
            if (!x.mut)
              throw this.err('E067', `\`${name}\` changes this, so mark it with \`mut\``, x.e.tok, {
                fix: { ...fix(x.e.tok, 'mut '), end: x.e.tok.pos },
              });
            const p = this.mutPlace(x.e);
            if (p.t !== ps[i])
              throw this.err('E101', `expected ${show(ps[i])}, but this is ${show(p.t)}`, x.e.tok);
            return { ...p, mutArg: true };
          }),
        );
        return this.callLam(b.lam, b.hidden, es, tok);
      }
      const d = this.ck.types.get(name);
      if (d?.k === 'struct') return this.construct(d, args, a, exp);
      if (d?.k === 'enum')
        throw this.err('E060', `pick a variant of ${name}: ${d.variants.map((v) => v.name).join(', ')}`, tok);
      if (this.ck.variants.has(name) && !this.ck.fns.has(name))
        return this.variant(name, null, args, tok, exp);
    }
    if (!this.ck.fns.has(name)) this.ck.auto(name);
    const c = this.ck.fns.get(name);
    const bi = BUILTINS[name];
    if (bi) {
      let use = !c;
      if (!use) {
        // both exist: the first argument's type decides
        if (args[0] && args[0].e.k !== 'lambda') {
          args[0].pre = args[0].self && bi.mut ? null : this.ex(args[0].e);
          const t = args[0].pre ? args[0].pre.t : this.peekType(args[0].e);
          use = bi.fits ? bi.fits(t) : t.k !== 'struct';
          if (t === T.err) throw quiet();
          if (!use && ['name', 'field', 'index'].includes(args[0].e.k)) args[0].pre = null;
        } else use = false;
      }
      if (use) return bi.go(this, args, tok, exp, a);
    }
    if (!c) {
      if (this.ck.lost.has(name)) throw quiet();
      if (name === 'println')
        throw this.err('E100', "Curtain's `print` already ends the line", tok, {
          hint: 'write `print(...)`',
          fix: fix(tok, 'print'),
        });
      const s = closest(name, [
        ...[...this.ck.fns.keys()].filter((n) => !n.startsWith('_') && !n.startsWith('op')),
        ...Object.keys(BUILTINS).filter((n) => n[0] !== '_'),
        ...Object.keys(AUTO),
        ...this.ck.types.keys(),
        ...this.ck.variants.keys(),
      ]);
      const inMod = this.ck.elsewhere?.(name);
      throw this.err(
        'E100',
        `there is no function called \`${name}\``,
        tok,
        inMod
          ? { hint: `it lives in the \`${inMod}\` module: add \`use ${inMod}\` at the top` }
          : s
            ? { hint: `did you mean \`${s}\`?`, fix: fix(tok, s) }
            : {},
      );
    }
    return this.resolveCall(c, name, args, tok, exp);
  }
  // point.with(x: 3): a copy with some fields replaced
  with_(a, args) {
    let e = this.ex(a.self);
    if (e.t === T.err) throw quiet();
    if (e.t.k !== 'struct' || e.t.variants)
      throw this.err('E063', `\`with\` works on structs, but this is ${show(e.t)}`, a.self.tok);
    const t = e.t;
    if (t.decl) this.ck.noteUse(this.decl, t.decl, a.f.tok);
    const owned = e.own && heap(t);
    e = e.place && !e.own ? this.stab(e) : this.spill(e);
    const names = t.fields.map((f) => f.name);
    const slot = args.map((x) => {
      const i = names.indexOf(x.name);
      if (i >= 0) return i;
      const s = closest(x.name, names);
      throw this.err(
        'E063',
        `${show(t)} has no field \`${x.name}\``,
        x.at,
        s
          ? { hint: `did you mean \`${s}\`?`, fix: fix(x.at, s) }
          : { hint: `its fields are: ${names.join(', ')}` },
      );
    });
    const es = this.seq(
      args.map((x, k) => () => {
        const f = t.fields[slot[k]];
        return this.own(this.co(this.ex(x.e, f.t), f.t, x.e.tok, `field \`${f.name}\` is`));
      }),
    );
    const fs = t.fields.map((f, i) => {
      const k = slot.lastIndexOf(i);
      if (k >= 0) return es[k];
      const p = this.fld(e, i);
      return owned && heap(p.t) ? { op: 'take', e: p, t: p.t, own: true, fx: 0 } : this.own(p);
    });
    return { op: 'mk', args: fs, t, own: heap(t), fx: fxOf(...fs) };
  }
  peekType(ast) {
    const b = this.blk,
      n = b.length,
      d = this.f.locals.length;
    const e = this.ex(ast);
    b.length = n;
    this.f.locals.length = d;
    return e.t;
  }
  callLam(lam, hidden, es, tok) {
    const caps = hidden ? hidden.map((l) => (l.op ? l : this.loc(l))) : lam.captures.map((c) => c.arg);
    lam.captures.forEach((c, i) => {
      if (c.p.mode === 'mut') this.markMut(caps[i].root, tok);
    });
    return this.call(lam.f, [...caps, ...es], tok);
  }
  lambda(ast, pt, env, from) {
    const through = ast.k === 'name' && this.look(ast.name);
    if (through?.k === 'lam') {
      const { lam, hidden } = through;
      if (lam.ps.length !== pt.ps.length)
        throw this.err('E065', 'this function takes a different number of values', ast.tok);
      lam.ps.forEach((t, i) => {
        if (lam.muts[i] !== !!pt.ps[i].mut || this.ck.unify(pt.ps[i], t, env, from) < 0)
          throw this.err(
            'E101',
            `this function takes ${show(t)}, but ${typeText(pt.ps[i])} is needed`,
            ast.tok,
          );
      });
      if (pt.ret) this.ck.unify(pt.ret, lam.f.ret, env, from);
      return {
        ...lam,
        captures: lam.captures.map((c, i) => ({
          p: c.p,
          arg: hidden[i].op ? hidden[i] : this.loc(hidden[i]),
        })),
      };
    }
    const f = this.ck.newFn('lambda', null);
    f.env = { ...env, tps: [], tv: new Map(this.f.env?.tv || []), ad: this.ad };
    f.capList = [];
    const c = new Ctx(this.ck, f, this);
    c.decl = this.decl;
    c.push();
    if (ast.k === 'name') {
      const ps = pt.ps.map((p, i) => ({ name: 'a' + i, at: null, type: null, mut: p.mut }));
      ast = {
        ps,
        body: {
          k: 'block',
          tok: ast.tok,
          stmts: [
            {
              k: 'expr',
              tok: ast.tok,
              e: {
                k: 'call',
                f: ast,
                args: ps.map((p) => ({ mut: p.mut, e: { k: 'name', name: p.name, tok: ast.tok } })),
                tok: ast.tok,
              },
            },
          ],
        },
        tok: ast.tok,
      };
    }
    if (ast.ps.length !== pt.ps.length)
      throw this.err(
        'E065',
        `this lambda should take ${pt.ps.length} value${pt.ps.length === 1 ? '' : 's'}, but it names ${ast.ps.length}`,
        ast.tok,
        { hint: `write \`|${pt.ps.map((_, i) => 'abcdef'[i]).join(', ')}| ...\`` },
      );
    const ts = pt.ps.map((p, i) => {
      if (ast.ps[i].type) {
        const t = this.ck.resolve(ast.ps[i].type, this.f.env, this.decl);
        if (this.ck.unify(p, t, env) < 0)
          throw this.err('E101', `this parameter should be ${typeText(p)}`, ast.ps[i].at);
        return t;
      }
      const free = freeVar(p, env);
      if (free) {
        this.ck.settle(env, [free]);
        if (freeVar(p, env))
          throw this.err('E061', `can't tell the type of \`${ast.ps[i].name}\``, ast.ps[i].at || ast.tok, {
            hint: `write it: \`|${ast.ps[i].name}: i32| ...\``,
          });
      }
      return this.ck.resolve(p, env, from);
    });
    const own = ts.map((t, i) => {
      if (ast.ps[i].mut && !pt.ps[i].mut)
        throw this.err('E067', `\`${ast.ps[i].name}\` can't be changed here`, ast.ps[i].at, {
          hint: 'this function only hands over a value to look at; return the new value instead',
        });
      const e = c.param(ast.ps[i].name, t, ast.ps[i].mut ? 'mut' : 'val', ast.ps[i].at);
      c.bind(ast.ps[i].name, { k: 'loc', l: e.l });
      return e;
    });
    let rt = null;
    if (!pt.ret) rt = T.void;
    else if (!freeVar(pt.ret, env)) rt = this.ck.resolve(pt.ret, env, from);
    f.ret = rt;
    f.name = 'lambda';
    c.body(ast.body);
    if (c.poison) throw quiet();
    if (pt.ret && !rt && this.ck.unify(pt.ret, f.ret, env, from) < 0)
      throw this.err(
        'E101',
        `this lambda should give ${typeText(pt.ret)}, but gives ${show(f.ret)}`,
        ast.tok,
      );
    f.params = [...f.capList.map((x) => x.p), ...own.map((e) => e.l)];
    const lam = { id: ++lamIds, f, ps: ts, muts: ast.ps.map((p) => !!p.mut), captures: f.capList };
    return lam;
  }
  construct(d, args, a, exp) {
    const tok = a.f.tok;
    const env = { tv: new Map(), tps: d.tps, ad: this.ad && !d.rawAd };
    if (exp?.decl === d) d.tps.forEach((n, k) => env.tv.set(n, exp.args[k]));
    this.ck.noteUse(this.decl, d, tok);
    const slot = new Map();
    let pos = 0;
    args.forEach((x) => {
      let i = x.name ? d.fields.findIndex((f) => f.name === x.name) : pos++;
      if (i < 0) {
        const s = closest(
          x.name,
          d.fields.map((f) => f.name),
        );
        throw this.err(
          'E063',
          `${d.name} has no field \`${x.name}\``,
          x.at,
          s
            ? { hint: `did you mean \`${s}\`?`, fix: fix(x.at, s) }
            : { hint: `its fields are: ${d.fields.map((f) => f.name).join(', ')}` },
        );
      }
      if (i >= d.fields.length)
        throw this.err(
          'E065',
          `${d.name} has ${d.fields.length} field${d.fields.length === 1 ? '' : 's'}, but got ${args.length} values`,
          x.e.tok,
        );
      if (slot.has(i)) throw this.err('E065', `\`${d.fields[i].name}\` is given twice`, x.e.tok);
      slot.set(i, x);
    });
    const miss = d.fields.filter((f, i) => !slot.has(i) && !f.def);
    if (miss.length)
      throw this.err('E066', `${d.name} is missing ${miss.map((f) => `\`${f.name}\``).join(', ')}`, tok, {
        hint: `add \`${miss.map((f) => `${f.name}: ...`).join(', ')}\`, or give the field a default value`,
      });
    const order = [...slot.keys()];
    const vals = new Map();
    const es = this.seq(
      order.map((i) => () => {
        const f = d.fields[i],
          x = slot.get(i);
        const w = freeVar(f.type, env) ? undefined : this.ck.resolve(f.type, env, d);
        const e = this.ex(x.e, w);
        if (!e || e.t === T.void) throw this.err('E052', "this doesn't give a value", x.e.tok);
        if (this.ck.unify(f.type, e.t, env, d) < 0) {
          if (w) this.co(e, w, x.e.tok, `field \`${f.name}\` is`);
          throw this.err(
            'E101',
            `field \`${f.name}\` expects ${typeText(f.type)}, but this is ${show(e.t)}`,
            x.e.tok,
          );
        }
        return e;
      }),
    );
    order.forEach((i, k) => vals.set(i, es[k]));
    this.ck.settle(env, d.tps);
    const un = d.tps.find((n) => !env.tv.has(n));
    if (un)
      throw this.err('E061', `can't tell what \`${un}\` is in ${d.name}`, tok, {
        hint: `say it: \`let x: ${d.name}<...> = ${d.name}()\``,
      });
    const st = this.ck.inst(
      d,
      d.tps.map((n) => env.tv.get(n)),
      env.ad,
    );
    const fs = st.fields.map((f, i) => {
      let e = vals.get(i);
      if (!e) {
        const c = new DefaultScope(this, d);
        e = c.run(() => this.ex(f.def, f.t));
      }
      return this.own(this.co(e, f.t, slot.get(i)?.e.tok || f.at, `field \`${f.name}\` is`));
    });
    return { op: 'mk', args: fs, t: st, own: heap(st), fx: fxOf(...fs) };
  }
  // Pick the best matching overload, then lower the call.
  resolveCall(cands, name, args, tok, exp, soft = false) {
    const lazy = (x) =>
      !x.pre &&
      (x.e.k === 'lambda' ||
        (x.e.k === 'name' && this.look(x.e.name)?.k === 'lam') ||
        (x.e.k === 'array' && !x.e.els.length) ||
        (x.e.k === 'name' && x.e.name === 'None') ||
        (x.e.k === 'name' &&
          !this.look(x.e.name) &&
          !this.ck.consts.has(x.e.name) &&
          !this.ck.variants.has(x.e.name) &&
          (this.ck.fns.has(x.e.name) || BUILTINS[x.e.name])));
    const place = (d) => {
      const m = [];
      let pos = 0;
      const used = new Set();
      for (const x of args) {
        const i = x.name ? d.params.findIndex((p) => p.name === x.name) : pos++;
        if (i < 0 || i >= d.params.length || used.has(i)) return null;
        used.add(i);
        m.push(i);
      }
      return d.params.every((p, i) => used.has(i) || p.def) ? m : null;
    };
    const via = cands.map((d) => ({ d, m: place(d) })).filter((v) => v.m);
    if (!via.length) {
      if (soft) return null;
      const d = cands[0];
      const bad = args.find((x) => x.name && !cands.some((c) => c.params.some((p) => p.name === x.name)));
      if (bad) {
        const s = closest(
          bad.name,
          d.params.map((p) => p.name),
        );
        throw this.err(
          'E065',
          `\`${name}\` has no parameter \`${bad.name}\``,
          bad.at,
          s ? { hint: `did you mean \`${s}\`?`, fix: fix(bad.at, s) } : { hint: sigText(d) },
        );
      }
      const need = d.params.filter((p) => !p.def).length - (args[0]?.self ? 1 : 0),
        got = args.length - (args[0]?.self ? 1 : 0);
      throw this.err(
        'E065',
        `\`${name}\` got ${got} value${got === 1 ? '' : 's'}, but ${got < need ? `needs ${need}` : `takes at most ${d.params.length - (args[0]?.self ? 1 : 0)}`}`,
        tok,
        { hint: cands.slice(0, 3).map(sigText).join('   or   ') },
      );
    }
    const one = via.length === 1 ? via[0] : null;
    const isRaw = (d) => d.params.some((p) => p.type.name === 'Var') || d.ret?.name === 'Var';
    // Evaluate arguments in the order they are written. With one candidate, what earlier
    // arguments say about its type names helps the later ones: `m.set(key, [])` just works.
    const known = { tv: new Map(), tps: one?.d.tps || [], ad: this.ad && one && !isRaw(one.d) };
    const learn = (k, e) => {
      if (one && one.d.tps.length && e.t && !e.lazy)
        this.ck.unify(one.d.params[one.m[k]].type, e.t, known, one.d);
      return e;
    };
    const es = this.seq(
      args.map((x, k) => () => {
        if (x.pre) {
          const e = x.pre === true ? x.e : x.pre;
          if (x.pre === true && one?.d.params[one.m[k]].mut) e.mutArg = true;
          return learn(k, e);
        }
        if (lazy(x)) return { lazy: true };
        const p = one?.d.params[one.m[k]];
        const mut = p ? p.mut : via.every((v) => v.d.params[v.m[k]].mut);
        if (mut) {
          if (!x.mut)
            throw this.err('E067', `\`${name}\` changes this, so mark it with \`mut\``, x.e.tok, {
              hint: `write \`mut ${this.ck.files.get(x.e.tok.file)?.slice(x.e.tok.pos, x.e.tok.end)}\``,
              fix: { ...fix(x.e.tok, 'mut '), end: x.e.tok.pos },
            });
          const e = this.mutPlace(x.e);
          return learn(k, { ...e, mutArg: true });
        }
        if (x.mut && !x.self && p)
          throw this.err('E067', `\`${name}\` doesn't change this, so \`mut\` isn't needed`, x.e.tok);
        let w;
        if (p && p.type.k !== 'fnt' && !freeVar(p.type, known)) w = this.ck.resolve(p.type, known, one.d);
        else if (!p && exp && this.vague(x.e)) {
          // `from_json(text).unwrap()`: work backwards from the type that is wanted.
          const n = this.ck.fns.get(x.e.f.name).find((d) => d.tps.length).ret.name;
          for (const v of via) {
            const pt = v.d.params[v.m[k]].type;
            const env = { tv: new Map(), tps: v.d.tps };
            if (
              !w &&
              pt.name === n &&
              v.d.ret &&
              this.ck.unify(v.d.ret, exp, env, v.d) >= 0 &&
              !freeVar(pt, env)
            )
              w = this.ck.resolve(pt, env, v.d);
          }
        }
        const e = this.ex(x.e, w);
        if (!e || e.t === T.void) throw this.err('E052', "this doesn't give a value to pass", x.e.tok);
        return learn(k, this.borrow(e));
      }),
    );
    if (es.some((e) => e.t === T.err)) throw quiet();
    // Score every candidate.
    let best = null;
    for (const v of via) {
      const env = { tv: new Map(), tps: v.d.tps, ad: this.ad && !isRaw(v.d) };
      let cost = isRaw(v.d) && this.ad ? -1 : 0;
      let bad = -1;
      for (let k = 0; k < es.length && bad < 0; k++) {
        if (es[k].lazy) {
          if (
            (v.d.params[v.m[k]].type.k === 'fnt') !==
            (args[k].e.k === 'lambda' || (args[k].e.k === 'name' && args[k].e.name !== 'None'))
          )
            bad = k;
          continue;
        }
        const c = this.ck.unify(v.d.params[v.m[k]].type, es[k].t, env, v.d);
        if (c < 0) bad = k;
        else cost += c;
      }
      if (bad >= 0) {
        v.bad = bad;
        continue;
      }
      if (v.d.tps.length) cost += 0.5;
      if (v.d.std) cost += 0.1;
      if (!best || cost < best.cost) best = { ...v, env, cost };
    }
    if (!best) {
      if (soft) return null;
      if (one) {
        const p = one.d.params[one.m[one.bad]];
        const x = args[one.bad];
        const at = x.e.tok || tok;
        if (!freeVar(p.type, { tps: one.d.tps, tv: new Map() }) && p.type.k !== 'fnt') {
          this.co(
            es[one.bad],
            this.ck.resolve(p.type, { ad: this.ad }, one.d),
            at,
            `\`${p.name}\` in \`${name}\` is`,
          );
        }
        throw this.err(
          'E101',
          `\`${p.name}\` in \`${name}\` should be ${typeText(p.type)}, but this is ${es[one.bad].t ? show(es[one.bad].t) : 'something else'}`,
          at,
          { hint: sigText(one.d) },
        );
      }
      throw this.err(
        'E068',
        `\`${name}\` doesn't work with (${es.map((e) => (e.lazy ? '…' : show(e.t))).join(', ')})`,
        tok,
        {
          hint: `it accepts: ${via
            .slice(0, 4)
            .map((v) => `(${v.d.params.map((p) => typeText(p.type)).join(', ')})`)
            .join('  or  ')}`,
        },
      );
    }
    const { d, m, env } = best;
    this.ck.noteUse(this.decl, d, tok);
    if (exp && d.ret && d.tps.length && !exp.lit) {
      const keep = new Map(env.tv);
      if (this.ck.unify(d.ret, exp, env, d) < 0) env.tv = keep;
    }
    const lams = new Array(d.params.length).fill(null);
    const out = new Array(d.params.length).fill(null);
    es.forEach((e, k) => {
      if (!e.lazy) out[m[k]] = e;
    });
    es.forEach((e, k) => {
      if (!e.lazy) return;
      const p = d.params[m[k]];
      if (p.type.k === 'fnt') lams[m[k]] = this.lambda(args[k].e, p.type, env, d);
      else {
        this.ck.settle(env, d.tps);
        if (freeVar(p.type, env)) throw this.err('E061', "can't tell the type of this value", args[k].e.tok);
        out[m[k]] = this.borrow(this.ex(args[k].e, this.ck.resolve(p.type, env, d)));
      }
    });
    this.ck.settle(env, d.tps);
    const un = d.tps.find((n) => !env.tv.has(n));
    if (un)
      throw this.err('E061', `can't tell what \`${un}\` is in this call to \`${name}\``, tok, {
        hint: `write the type of the result: \`let x: ... = ${name}(...)\``,
      });
    d.params.forEach((p, i) => {
      if (p.type.k === 'fnt') return;
      const t = this.ck.resolve(p.type, env, d);
      const k = m.indexOf(i);
      if (out[i])
        out[i] = this.co(out[i], t, (k >= 0 && args[k].e.tok) || tok, `\`${p.name}\` in \`${name}\` is`);
      else {
        const c = new DefaultScope(this, d);
        out[i] = this.borrow(
          this.co(
            c.run(() => this.ex(p.def, t)),
            t,
            p.at,
          ),
        );
      }
      if (p.mut && !out[i].mutArg) {
        if (!out[i].place)
          throw this.err('E054', "this can't be changed because it isn't stored anywhere", tok);
      }
    });
    const f = this.ck.instantiate(d, env.tv, lams, env.ad, tok);
    const flat = [];
    const uses = [];
    d.params.forEach((p, i) => {
      if (lams[i])
        lams[i].captures.forEach((c) => {
          flat.push(c.arg);
          uses.push([c.arg.root, c.p.mode === 'mut', c.arg.t]);
        });
      else {
        flat.push(out[i]);
        uses.push([out[i].place ? rootOf(out[i]) : null, p.mut, out[i].t]);
      }
    });
    // Exclusive access: nothing else may touch a value while a `mut` parameter holds it.
    uses.forEach(([r, mu], i) => {
      if (r && mu)
        uses.forEach(([q, m2, t2], j) => {
          if (i !== j && q === r && (m2 || heap(t2)))
            throw this.err('E041', `\`${r.name}\` is being changed and used in the same call`, tok, {
              hint: `pass a copy for one of them: \`${r.name}.copy()\``,
            });
        });
    });
    return this.call(f, flat, tok);
  }
}

// Default values are written next to the declaration, so they must not see the caller's variables.
class DefaultScope {
  constructor(ctx, d) {
    this.c = ctx;
    this.d = d;
  }
  run(fn) {
    const c = this.c;
    const s = c.scopes,
      p = c.parent;
    const inner = { names: new Map(), owned: s[s.length - 1].owned };
    c.scopes = [inner];
    c.parent = null;
    try {
      return fn();
    } finally {
      c.scopes = s;
      c.parent = p;
    }
  }
}
export function freeVar(p, env) {
  if (p.k === 'arr') return freeVar(p.el, env);
  if (p.k === 'fnt') {
    for (const x of p.ps) {
      const r = freeVar(x, env);
      if (r) return r;
    }
    return p.ret ? freeVar(p.ret, env) : null;
  }
  if (env.tps?.includes(p.name) && !p.args.length) return env.tv.has(p.name) ? null : p.name;
  for (const x of p.args) {
    const r = freeVar(x, env);
    if (r) return r;
  }
  return null;
}
export function wrap(v, t) {
  return t.signed ? BigInt.asIntN(t.bits, v) : BigInt.asUintN(t.bits, v);
}
export { RANGE, PRIMS };
