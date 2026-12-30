// The checker turns syntax trees into typed IR. It resolves names and types,
// creates one copy of each generic function per set of types, and decides who
// owns every piece of memory, so no garbage collector is needed.
import { Diag, closest } from './diag.js';
import { parse } from './parser.js';
import { T, PRIMS, vecT, arr, newStruct, findType, lamType, heap, show, resetTypes } from './types.js';
import { Ctx } from './lower.js';
import { finish } from './passes.js';

const AUTO = Object.create(null);
for (const [m, names] of Object.entries({
  json: ['to_json', 'from_json', 'Json', 'as_text', 'as_num', 'as_bool', 'as_list'],
  time: [
    'Date',
    'today',
    'date_of',
    'unix_time',
    'iso',
    'long_date',
    'clock_time',
    'day_name',
    'month_name',
    'day_number',
  ],
}))
  for (const n of names) AUTO[n] = m;
export { AUTO };

export class Checker {
  constructor(load) {
    resetTypes();
    this.load = load; // (path, fromFile) => { file, src } | null
    this.files = new Map();
    this.std = new Set();
    this.decls = [];
    this.fns = new Map();
    this.types = new Map();
    this.consts = new Map();
    this.variants = new Map();
    this.tests = [];
    this.errors = [];
    this.warnings = [];
    this.insts = new Map();
    this.irfns = [];
    this.globals = [];
    this.queue = [];
    this.ids = 0;
    this.lost = new Set();
    this.use('prelude', null, null);
  }

  // ---- loading ----
  use(path, fromFile, tok) {
    const r = this.load(path, fromFile);
    if (!r)
      throw new Diag('E020', `can't find the module \`${path}\``, tok, {
        hint: 'built-in modules are `film` and `ai`. For your own file write use "./name.ctn"',
      });
    if (!this.files.has(r.file)) this.add(r.file, r.src, r.std);
  }
  // Some names bring their module along by themselves, so nobody has to import `to_json`.
  auto(name) {
    const m = AUTO[name];
    if (m && !this.files.has(`std/${m}.ctn`)) this.use(m, null, null);
  }
  add(file, src, std = false) {
    this.files.set(file, src);
    if (std) this.std.add(file);
    const { decls, errors, lost } = parse(src, file);
    this.errors.push(...errors);
    lost.forEach((n) => this.lost.add(n));
    for (const d of decls) {
      d.std = std;
      if (std && /^Tuple[234]$/.test(d.name)) d.fields.forEach((f, i) => (f.name = String(i)));
      d.uses = new Map();
      d.src = src;
      try {
        this.declare(d);
      } catch (e) {
        this.report(e);
      }
    }
    return decls;
  }
  declare(d) {
    this.decls.push(d);
    const clash = (map, what) => {
      const o = map.get(d.name);
      if (o && !o.std && !d.std)
        throw new Diag('E021', `\`${d.name}\` is already declared`, d.at, {
          note: `the first ${what} is on line ${lineOf(o.src, o.at.pos)}`,
        });
      if (o && d.std) return true;
      map.set(d.name, d);
      return false;
    };
    switch (d.k) {
      case 'use':
        this.use(d.path, d.tok.file, d.at);
        break;
      case 'fn': {
        const l = this.fns.get(d.name) || [];
        const key = (x) => x.params.map((p) => typeText(p.type)).join();
        const same = l.find((o) => key(o) === key(d));
        if (same && !same.std && !d.std)
          throw new Diag('E021', `\`${d.name}\` with these parameters is already declared`, d.at, {
            note: `the first one is on line ${lineOf(same.src, same.at.pos)}`,
            hint: 'functions may share a name only when their parameter types differ',
          });
        // Functions that films and apps call have a fixed shape, so unused parameters are fine there.
        d.hook = !!(same?.std && !d.std) || ['camera', 'world', 'app'].includes(d.name);
        const names = new Set();
        for (const p of d.params) {
          if (names.has(p.name)) throw new Diag('E021', `parameter \`${p.name}\` appears twice`, p.at);
          names.add(p.name);
        }
        this.fns.set(
          d.name,
          same ? l.map((o) => (o === same && same.std ? d : o)) : d.std ? [...l, d] : [d, ...l],
        );
        break;
      }
      case 'struct':
        clash(this.types, 'type');
        break;
      case 'enum':
        clash(this.types, 'type');
        d.variants.forEach((v, i) => {
          const l = this.variants.get(v.name) || [];
          this.variants.set(v.name, d.std ? [...l, { d, i, v }] : [{ d, i, v }, ...l]);
        });
        break;
      case 'const':
        clash(this.consts, 'constant');
        break;
      case 'gvar':
        if (!d.std)
          throw new Diag('E022', 'Curtain has no global variables that change', d.tok, {
            hint: 'use `const` for fixed values, or pass the value to functions as a `mut` parameter. This is what keeps a change in one place from breaking another',
          });
        this.consts.set(d.name, d);
        break;
      case 'test':
        this.tests.push(d);
        break;
    }
  }
  report(e) {
    if (!(e instanceof Diag)) throw e;
    if (e.message !== '#quiet') this.errors.push(e);
  }
  warn(code, msg, tok, extra) {
    if (!this.std.has(tok.file)) this.warnings.push(new Diag(code, msg, tok, extra));
  }
  noteUse(from, to, tok) {
    if (!from || from === to) return;
    let l = from.uses.get(to);
    if (!l) from.uses.set(to, (l = []));
    if (!l.some((t) => t.pos === tok.pos && t.file === tok.file)) l.push(tok);
  }

  // ---- types ----
  resolve(t, env = {}, from = null) {
    if (t.k === 'arr') return arr(this.resolve(t.el, env, from));
    if (t.k === 'fnt')
      throw new Diag('E030', 'a function type can only be used for a parameter', t.tok, {
        hint: "lambdas are passed straight to functions and compiled away; they can't be stored",
      });
    const tv = env.tv?.get(t.name);
    if (tv) return tv;
    if (env.ad && t.name === 'f32') return this.varT();
    if (env.ad && /^vec[234]$/.test(t.name))
      throw new Diag('E031', `\`${t.name}\` can't be used inside \`grad\` yet`, t.tok, {
        hint: 'use separate f32 values',
      });
    if (PRIMS.includes(t.name)) return T[t.name];
    if (!this.types.has(t.name)) this.auto(t.name);
    const d = this.types.get(t.name);
    if (!d) {
      if (this.lost.has(t.name)) throw quiet();
      const alias = {
        int: 'i32',
        float: 'f32',
        double: 'f64',
        string: 'str',
        String: 'str',
        bytes: '[u8]',
        number: 'f32',
        boolean: 'bool',
        usize: 'i32',
        Vec3: 'vec3',
        Vector3: 'vec3',
      }[t.name];
      const c = alias || closest(t.name, [...PRIMS, ...this.types.keys(), ...(env.tv?.keys() || [])]);
      throw new Diag(
        'E032',
        `there is no type called \`${t.name}\``,
        t.tok,
        c ? { hint: `did you mean \`${c}\`?`, fix: fix(t.tok, c) } : {},
      );
    }
    if (from) this.noteUse(from, d, t.tok);
    if (d.tps.length !== t.args.length)
      throw new Diag(
        'E033',
        `\`${t.name}\` needs ${d.tps.length} type${d.tps.length === 1 ? '' : 's'} in \`< >\`, but got ${t.args.length}`,
        t.tok,
        { hint: d.tps.length ? `write \`${t.name}<${d.tps.join(', ')}>\`` : undefined },
      );
    return this.inst(
      d,
      t.args.map((a) => this.resolve(a, env, from)),
      env.ad && !d.rawAd,
    );
  }
  varT() {
    const d = this.types.get('Var');
    return this.inst(d, [], false);
  }
  inst(d, args, ad = false) {
    const key = d.name + (args.length ? `<${args.map((a) => a.key).join()}>` : '') + (ad ? '~ad' : '');
    const old = findType(key);
    if (old) return old;
    const st = newStruct(key, { name: d.name, decl: d, args, ad });
    const env = { tv: new Map(d.tps.map((n, i) => [n, args[i]])), ad };
    if (d.k === 'struct') {
      const seen = new Set();
      for (const f of d.fields) {
        if (seen.has(f.name))
          throw new Diag('E021', `field \`${f.name}\` appears twice in \`${d.name}\``, f.at);
        seen.add(f.name);
        const t = this.resolve(f.type, env, d);
        if (t === st || (t.k === 'struct' && !t.done))
          throw new Diag('E034', `\`${d.name}\` contains itself, so its size would be infinite`, f.at, {
            hint: `use a list: \`${f.name}: [${show(t)}]\``,
          });
        st.fields.push({ name: f.name, t, def: f.def, at: f.at });
      }
    } else {
      // An enum becomes a tag plus shared slots; variants reuse slots of the same type.
      st.fields.push({ name: '#tag', t: T.i32 });
      st.variants = d.variants.map((v) => {
        const used = new Set();
        const slots = [];
        const ts = v.types.map((x) => this.resolve(x, env, d));
        for (const t of ts) {
          if (t === st || (t.k === 'struct' && !t.done))
            throw new Diag('E034', `\`${d.name}\` contains itself, so its size would be infinite`, v.at, {
              hint: `use a list: \`${v.name}([${show(t)}])\``,
            });
          let i = st.fields.findIndex((f, j) => j > 0 && f.t === t && !used.has(j));
          if (i < 0) {
            i = st.fields.length;
            st.fields.push({ name: '#' + i, t });
          }
          used.add(i);
          slots.push(i);
        }
        return { name: v.name, ts, slots };
      });
    }
    st.done = true;
    delete st.heap;
    heap(st);
    return st;
  }

  // Match a written type against an actual one, filling in type variables.
  // Returns a cost (0 = exact, higher = needs a literal conversion) or -1.
  unify(pt, t, env, from) {
    if (t === T.err) return 0;
    if (pt.k === 'fnt') return t.k === 'lam' ? 0 : -1;
    if (pt.k === 'arr') return t.k === 'arr' ? this.unify(pt.el, t.el, env, from) : -1;
    if (env.tps?.includes(pt.name) && !pt.args.length) {
      const b = env.tv.get(pt.name);
      if (!b) {
        if (t.lit) {
          (env.soft ||= new Map()).has(pt.name) || env.soft.set(pt.name, t);
          if (t.k === 'flit') env.soft.set(pt.name, t);
          return 1;
        }
        env.tv.set(pt.name, t);
        return 1;
      }
      return fits(t, b);
    }
    if (pt.args.length) {
      const d = this.types.get(pt.name);
      if (!d) {
        this.resolve(pt, env, from);
        return -1;
      }
      if (t.k !== 'struct' || t.decl !== d) return -1;
      let c = 0;
      for (let i = 0; i < pt.args.length; i++) {
        const x = this.unify(pt.args[i], t.args[i], env, from);
        if (x < 0) return -1;
        c += x;
      }
      return c;
    }
    if (env.ad && /^vec[234]$/.test(pt.name)) return -1;
    return fits(t, this.resolve(pt, env, from));
  }
  settle(env, tps) {
    for (const n of tps)
      if (!env.tv.has(n) && env.soft?.has(n))
        env.tv.set(n, env.soft.get(n).k === 'ilit' ? T.i32 : env.ad ? this.varT() : T.f32);
  }

  // ---- functions ----
  // One IR function per (declaration, type arguments, lambdas, grad mode).
  instantiate(d, tv, lams, ad, tok) {
    const key = `${d.std ? 's' : 'u'}${d.tok.file}:${d.tok.pos}|${d.tps.map((n) => tv.get(n)?.key).join()}|${lams.map((l) => l?.id ?? '').join()}|${ad ? 'ad' : ''}`;
    let f = this.insts.get(key);
    if (f) {
      if (!f.ret)
        throw new Diag('E035', `\`${d.name}\` calls itself, so it needs a written return type`, d.at, {
          hint: `write \`fn ${d.name}(...) -> i32\``,
        });
      return f;
    }
    f = this.newFn(d.name, d);
    f.ad = ad;
    f.env = { tv, ad, tps: d.tps };
    f.lams = lams;
    this.insts.set(key, f);
    if (++this.depth > 200) {
      this.depth = 0;
      throw new Diag('E036', `\`${d.name}\` keeps creating new versions of itself without end`, tok || d.at);
    }
    try {
      if (d.ret) f.ret = this.resolve(d.ret, f.env, d);
      else if (!d.arrow) f.ret = T.void;
      const c = new Ctx(this, f);
      c.params(d, lams);
      if (f.ret) this.queue.push(() => c.body(d.body));
      else c.body(d.body);
    } finally {
      this.depth--;
    }
    return f;
  }
  depth = 0;
  newFn(name, decl) {
    const f = { id: ++this.ids, name, decl, params: [], locals: [], body: null, ret: null, calls: new Set() };
    this.irfns.push(f);
    return f;
  }
  // Helper functions that the compiler writes itself (cloning, grad plumbing).
  synth(name, ps, ret, build) {
    const key = 'synth:' + name;
    let f = this.insts.get(key);
    if (f) return f;
    f = this.newFn(name, null);
    f.ret = ret;
    f.env = { tv: new Map() };
    f.synth = true;
    this.insts.set(key, f);
    const c = new Ctx(this, f);
    const es = ps.map(([n, t, mode]) => c.param(n, t, mode || 'val'));
    c.synthBody(() => build(c, ...es));
    return f;
  }
  // Functions written as Curtain source on demand, for example to print a struct.
  gen(key, src) {
    let d = this.insts.get('gen:' + key);
    if (d) return d;
    src = src();
    const { decls, errors } = parse(src, `<${key}>`);
    if (errors.length) throw errors[0];
    d = decls[0];
    d.std = true;
    d.uses = new Map();
    d.src = src;
    this.insts.set('gen:' + key, d);
    return d;
  }
  drain() {
    while (this.queue.length) {
      const q = this.queue.shift();
      q();
    }
  }

  constInfo(d) {
    if (d.g) {
      if (d.g === 'busy') throw new Diag('E037', `\`${d.name}\` is defined in terms of itself`, d.at);
      if (d.g === 'bad') throw quiet();
      return d.g;
    }
    d.g = 'busy';
    try {
      const f = this.newFn('const ' + d.name, d);
      f.env = { tv: new Map() };
      f.isConst = true;
      const c = new Ctx(this, f);
      const t = d.type ? this.resolve(d.type, f.env, d) : null;
      f.ret = t;
      const inline = c.constBody(d.e, t, d.k === 'gvar');
      d.g = { id: ++this.ids, name: d.name, t: f.ret, init: f, inline, mut: d.k === 'gvar', decl: d };
      if (!inline) this.globals.push(d.g);
      else this.irfns.splice(this.irfns.indexOf(f), 1);
    } catch (e) {
      d.g = 'bad';
      throw e;
    }
    return d.g;
  }

  // ---- whole program ----
  // roots: 'main' | 'tests' | 'check' | function names. Every function is checked in 'check' mode, used or not.
  run(mode) {
    const roots = [],
      every = [];
    const attempt = (fn) => {
      try {
        return fn();
      } catch (e) {
        this.report(e);
        return null;
      }
    };
    if (mode.all)
      for (const d of this.decls) {
        if (d.std) continue;
        if (d.k === 'fn' && !d.tps.length && !d.params.some((p) => p.type.k === 'fnt')) {
          const f = attempt(() => this.instantiate(d, new Map(), [], false));
          if (f) every.push(f);
        } else if (d.k === 'const') attempt(() => this.constInfo(d));
        else if ((d.k === 'struct' || d.k === 'enum') && !d.tps.length) attempt(() => this.inst(d, []));
        this.safeDrain();
      }
    for (const r of mode.roots || []) {
      const d = this.fns.get(r)?.find((x) => !x.tps.length);
      if (!d) {
        if (!this.errors.length)
          this.errors.push(
            new Diag('E038', `there is no \`${r}\` function to run`, null, {
              hint: r === 'main' ? 'add `fn main() { ... }`' : undefined,
            }),
          );
        continue;
      }
      const f = attempt(() => this.instantiate(d, new Map(), [], false));
      if (f) roots.push(f);
      this.safeDrain();
    }
    const tests = [];
    if (mode.tests || mode.all)
      for (const d of this.tests)
        if (!d.std) {
          const f = this.newFn('test ' + d.name, d);
          f.ret = T.void;
          f.env = { tv: new Map() };
          f.isTest = true;
          const c = new Ctx(this, f);
          attempt(() => c.body(d.body));
          this.safeDrain();
          roots.push(f);
          tests.push(f);
        }
    if (this.errors.length) return null;
    return finish(this, roots, tests, every);
  }
  safeDrain() {
    while (this.queue.length) {
      const q = this.queue.shift();
      try {
        q();
      } catch (e) {
        this.report(e);
      }
    }
  }
}

export const quiet = () => new Diag('E000', '#quiet', null);
export const fix = (tok, text) => ({ file: tok.file, pos: tok.pos, end: tok.end, text });
export const lineOf = (src, pos) => {
  let n = 1;
  for (let i = 0; i < pos; i++) if (src.charCodeAt(i) === 10) n++;
  return n;
};
export function fits(t, want) {
  if (t === want || t === T.never) return 0;
  if (t.k === 'ilit') return want.int ? (want === T.i32 ? 1 : 2) : want.flt || want.name === 'Var' ? 3 : -1;
  if (t.k === 'flit') return want.flt || want.name === 'Var' ? (want === T.f64 ? 2 : 1) : -1;
  return -1;
}
export function typeText(t) {
  if (t.k === 'arr') return `[${typeText(t.el)}]`;
  if (t.k === 'fnt')
    return `fn(${t.ps.map((p) => (p.mut ? 'mut ' : '') + typeText(p)).join(', ')})${t.ret ? ' -> ' + typeText(t.ret) : ''}`;
  if (t.name === 'Option') return typeText(t.args[0]) + '?';
  if (/^Tuple[234]$/.test(t.name)) return `(${t.args.map(typeText).join(', ')})`;
  return t.name + (t.args.length ? `<${t.args.map(typeText).join(', ')}>` : '');
}
export const sigText = (d) =>
  `${d.name.replace(/^op(?=\W)/, 'op ')}(${d.params.map((p) => `${p.mut ? 'mut ' : ''}${p.name}: ${typeText(p.type)}${p.def ? ' = …' : ''}`).join(', ')})${d.ret ? ' -> ' + typeText(d.ret) : ''}`;
