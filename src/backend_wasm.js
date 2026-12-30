// WebAssembly backend: typed IR -> a binary module, with no external tools.
// Structs, vectors, lists and text live in wasm locals as separate numbers, so
// they need no memory of their own. `mut` parameters are passed in and handed
// back as extra results, which is exact because nothing else can touch them.
import { T, heap } from './types.js';
import { lineCol } from './diag.js';

const VT = { i32: 0x7f, i64: 0x7e, f32: 0x7d, f64: 0x7c };
const OP = {
  unreachable: 0,
  block: 2,
  loop: 3,
  if: 4,
  else: 5,
  end: 0x0b,
  br: 0x0c,
  br_if: 0x0d,
  return: 0x0f,
  drop: 0x1a,
  select: 0x1b,
  'i32.eqz': 0x45,
  'i32.eq': 0x46,
  'i32.ne': 0x47,
  'i32.lt_s': 0x48,
  'i32.lt_u': 0x49,
  'i32.gt_s': 0x4a,
  'i32.gt_u': 0x4b,
  'i32.le_s': 0x4c,
  'i32.le_u': 0x4d,
  'i32.ge_s': 0x4e,
  'i32.ge_u': 0x4f,
  'i64.eqz': 0x50,
  'i64.eq': 0x51,
  'i64.ne': 0x52,
  'i64.lt_s': 0x53,
  'i64.lt_u': 0x54,
  'i64.gt_s': 0x55,
  'i64.gt_u': 0x56,
  'i64.le_s': 0x57,
  'i64.le_u': 0x58,
  'i64.ge_s': 0x59,
  'i64.ge_u': 0x5a,
  'f32.eq': 0x5b,
  'f32.ne': 0x5c,
  'f32.lt': 0x5d,
  'f32.gt': 0x5e,
  'f32.le': 0x5f,
  'f32.ge': 0x60,
  'f64.eq': 0x61,
  'f64.ne': 0x62,
  'f64.lt': 0x63,
  'f64.gt': 0x64,
  'f64.le': 0x65,
  'f64.ge': 0x66,
  'i32.clz': 0x67,
  'i32.add': 0x6a,
  'i32.sub': 0x6b,
  'i32.mul': 0x6c,
  'i32.div_s': 0x6d,
  'i32.div_u': 0x6e,
  'i32.rem_s': 0x6f,
  'i32.rem_u': 0x70,
  'i32.and': 0x71,
  'i32.or': 0x72,
  'i32.xor': 0x73,
  'i32.shl': 0x74,
  'i32.shr_s': 0x75,
  'i32.shr_u': 0x76,
  'i64.add': 0x7c,
  'i64.sub': 0x7d,
  'i64.mul': 0x7e,
  'i64.div_s': 0x7f,
  'i64.div_u': 0x80,
  'i64.rem_s': 0x81,
  'i64.rem_u': 0x82,
  'i64.and': 0x83,
  'i64.or': 0x84,
  'i64.xor': 0x85,
  'i64.shl': 0x86,
  'i64.shr_s': 0x87,
  'i64.shr_u': 0x88,
  'f32.abs': 0x8b,
  'f32.neg': 0x8c,
  'f32.ceil': 0x8d,
  'f32.floor': 0x8e,
  'f32.trunc': 0x8f,
  'f32.sqrt': 0x91,
  'f32.add': 0x92,
  'f32.sub': 0x93,
  'f32.mul': 0x94,
  'f32.div': 0x95,
  'f64.abs': 0x99,
  'f64.neg': 0x9a,
  'f64.ceil': 0x9b,
  'f64.floor': 0x9c,
  'f64.trunc': 0x9d,
  'f64.sqrt': 0x9f,
  'f64.add': 0xa0,
  'f64.sub': 0xa1,
  'f64.mul': 0xa2,
  'f64.div': 0xa3,
  'i32.wrap_i64': 0xa7,
  'i64.extend_i32_s': 0xac,
  'i64.extend_i32_u': 0xad,
  'f32.convert_i32_s': 0xb2,
  'f32.convert_i32_u': 0xb3,
  'f32.convert_i64_s': 0xb4,
  'f32.convert_i64_u': 0xb5,
  'f32.demote_f64': 0xb6,
  'f64.convert_i32_s': 0xb7,
  'f64.convert_i32_u': 0xb8,
  'f64.convert_i64_s': 0xb9,
  'f64.convert_i64_u': 0xba,
  'f64.promote_f32': 0xbb,
  'i32.reinterpret_f32': 0xbc,
  'f32.reinterpret_i32': 0xbe,
};
const uleb = (n, out) => {
  n = Number(n);
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n) b |= 128;
    out.push(b);
  } while (n);
};
const sleb = (n, out) => {
  n = BigInt(n);
  for (;;) {
    const b = Number(n & 127n);
    n >>= 7n;
    if ((n === 0n && !(b & 64)) || (n === -1n && b & 64)) {
      out.push(b);
      return;
    }
    out.push(b | 128);
  }
};
const wt = (t) => (t === T.i64 || t === T.u64 ? 'i64' : t === T.f32 ? 'f32' : t === T.f64 ? 'f64' : 'i32');
const isU = (t) => t.int && !t.signed;

export function emitWasm(prog, opt = {}) {
  const checked = !opt.release;
  const flat = new Map();
  const locs = [];
  const locIds = new Map();
  const files = prog.ck.files;
  const leavesOf = (t) => {
    if (flat.has(t)) return flat.get(t);
    let r;
    if (t === T.void || t === T.never) r = [];
    else if (t.vec) r = Array(t.vec).fill(T.f32);
    else if (t === T.str || t.k === 'arr') r = [T.i32, T.i32, T.i32];
    else if (t.k === 'struct') r = t.fields.flatMap((f) => leavesOf(f.t));
    else r = [t];
    flat.set(t, r);
    return r;
  };
  const layouts = new Map();
  const lay = (t) => {
    if (layouts.has(t)) return layouts.get(t);
    let off = 0,
      al = 1;
    const ls = leavesOf(t).map((l) => {
      const s = l === T.u8 || l === T.bool ? 1 : l === T.i64 || l === T.u64 || l === T.f64 ? 8 : 4;
      off = (off + s - 1) & -s;
      al = Math.max(al, s);
      const o = { t: l, off, s };
      off += s;
      return o;
    });
    const r = { ls, size: Math.max(1, (off + al - 1) & -al) };
    layouts.set(t, r);
    return r;
  };
  const el = (t) => (t === T.str ? T.u8 : t.el);
  const fieldBase = (t, i) => {
    let n = 0;
    for (let j = 0; j < i; j++) n += leavesOf(t.fields[j].t).length;
    return n;
  };
  const loc = (tok) => {
    if (!tok || !files.has(tok.file)) return 0;
    const { line, col } = lineCol(files.get(tok.file), tok.pos);
    const s = `${tok.file}:${line}:${col}`;
    if (!locIds.has(s)) {
      locs.push(s);
      locIds.set(s, locs.length);
    }
    return locIds.get(s);
  };

  // ---- module pieces ----
  const types = [];
  const typeId = (ps, rs) => {
    const k = ps.join() + '>' + rs.join();
    let i = types.findIndex((x) => x.k === k);
    if (i < 0) {
      i = types.length;
      types.push({ k, ps, rs });
    }
    return i;
  };
  const imports = [];
  const imp = (name, ps, rs) => {
    const f = { name, imp: true, type: typeId(ps, rs), idx: imports.length };
    imports.push(f);
    return f;
  };
  const H = {
    print: imp('print', ['i32', 'i32', 'i32'], []),
    panic: imp('panic', ['i32', 'i32', 'i32'], []),
    trap: imp('trap', ['i32', 'i32', 'i32', 'i32'], []),
    fmt: imp('fmt', ['f64', 'i32', 'i32', 'i32'], ['i32']),
    fmti: imp('fmti', ['i64', 'i32', 'i32'], ['i32']),
    now: imp('now', ['i32'], ['f64']),
    m1: imp('m1', ['i32', 'f64'], ['f64']),
    m2: imp('m2', ['i32', 'f64', 'f64'], ['f64']),
    str2f: imp('str2f', ['i32', 'i32'], ['f64']),
    open: imp('open', ['i32', 'i32', 'i32'], ['i32']),
    fetch: imp('fetch', ['i32'], []),
    save: imp('save', ['i32', 'i32', 'i32', 'i32'], ['i32']),
    argc: imp('argc', [], ['i32']),
  };
  const funcs = [];
  const fn = (name, ps, rs) => {
    const f = { name, type: typeId(ps, rs), nparams: ps.length, locals: [], code: [], ps, rs };
    funcs.push(f);
    return f;
  };
  const globals = [];
  const wglob = (t) => {
    globals.push(t);
    return globals.length - 1;
  };
  const gHeap = wglob('i32'); // next free address
  const FREE = 16,
    SCRATCH = 160,
    DATA = 1024; // fixed low memory: free lists, number formatting
  const data = [];
  const strAt = new Map();
  let dataEnd = DATA;
  const enc = new TextEncoder();
  // Ready-made lists (letters, photos, models) sit in the file as they are.
  const blobAt = new Map();
  const constBlob = (d) => {
    if (!blobAt.has(d)) {
      dataEnd = (dataEnd + 15) & ~15;
      blobAt.set(d, dataEnd);
      data.push([dataEnd, new Uint8Array(d.buffer, d.byteOffset, d.byteLength)]);
      dataEnd += d.byteLength;
    }
    return blobAt.get(d);
  };
  const constStr = (s) => {
    if (strAt.has(s)) return strAt.get(s);
    const b = enc.encode(s);
    const r = [dataEnd, b.length];
    if (b.length) {
      data.push([dataEnd, b]);
      dataEnd += b.length;
    }
    strAt.set(s, r);
    return r;
  };

  // ---- assembler ----
  class Asm {
    constructor(f) {
      this.f = f;
      this.c = f.code;
      this.depth = 0;
      this.loops = [];
    }
    tmp(t) {
      this.f.locals.push(t);
      return this.f.nparams + this.f.locals.length - 1;
    }
    op(n) {
      const x = OP[n];
      if (x === undefined) throw new Error('wasm op ' + n);
      this.c.push(x);
      return this;
    }
    ix(o, i) {
      this.c.push(o);
      uleb(i, this.c);
      return this;
    }
    get(i) {
      return this.ix(0x20, i);
    }
    set(i) {
      return this.ix(0x21, i);
    }
    tee(i) {
      return this.ix(0x22, i);
    }
    gget(i) {
      return this.ix(0x23, i);
    }
    gset(i) {
      return this.ix(0x24, i);
    }
    i32(n) {
      this.c.push(0x41);
      sleb(BigInt.asIntN(32, BigInt(n)), this.c);
      return this;
    }
    i64(n) {
      this.c.push(0x42);
      sleb(BigInt.asIntN(64, BigInt(n)), this.c);
      return this;
    }
    f32(v) {
      this.c.push(0x43, ...new Uint8Array(new Float32Array([v]).buffer));
      return this;
    }
    f64(v) {
      this.c.push(0x44, ...new Uint8Array(new Float64Array([v]).buffer));
      return this;
    }
    call(f) {
      this.c.push(0x10, { ref: f });
      return this;
    }
    load(t, off) {
      const o =
        t === T.u8 || t === T.bool
          ? [0x2d, 0]
          : { i32: [0x28, 2], i64: [0x29, 3], f32: [0x2a, 2], f64: [0x2b, 3] }[wt(t)];
      this.c.push(...o);
      uleb(off, this.c);
      return this;
    }
    store(t, off) {
      const o =
        t === T.u8 || t === T.bool
          ? [0x3a, 0]
          : { i32: [0x36, 2], i64: [0x37, 3], f32: [0x38, 2], f64: [0x39, 3] }[wt(t)];
      this.c.push(...o);
      uleb(off, this.c);
      return this;
    }
    copy() {
      this.c.push(0xfc, 10, 0, 0);
      return this;
    }
    if(t) {
      this.c.push(0x04, t ? VT[t] : 0x40);
      this.depth++;
      return this;
    }
    else() {
      return this.op('else');
    }
    end() {
      this.c.push(0x0b);
      this.depth--;
      return this;
    }
    block() {
      this.c.push(0x02, 0x40);
      return ++this.depth;
    }
    loop() {
      this.c.push(0x03, 0x40);
      return ++this.depth;
    }
    br(d) {
      return this.ix(0x0c, this.depth - d);
    }
    brif(d) {
      return this.ix(0x0d, this.depth - d);
    }
    zero(t) {
      const w = wt(t);
      return w === 'i32' ? this.i32(0) : w === 'i64' ? this.i64(0) : w === 'f32' ? this.f32(0) : this.f64(0);
    }
  }

  // ---- runtime ----
  const malloc = fn('malloc', ['i32'], ['i32']);
  {
    // sizes are rounded up to powers of two; each size has a free list
    const a = new Asm(malloc);
    const c = a.tmp('i32'),
      p = a.tmp('i32'),
      e = a.tmp('i32');
    a.i32(32)
      .get(0)
      .i32(16)
      .get(0)
      .i32(16)
      .op('i32.gt_u')
      .op('select')
      .i32(1)
      .op('i32.sub')
      .op('i32.clz')
      .op('i32.sub')
      .set(c);
    a.get(c)
      .i32(2)
      .op('i32.shl')
      .load(T.i32, FREE)
      .tee(p)
      .if()
      .get(c)
      .i32(2)
      .op('i32.shl')
      .get(p)
      .load(T.i32, 0)
      .store(T.i32, FREE)
      .get(p)
      .op('return')
      .end();
    a.gget(gHeap)
      .tee(p)
      .i32(1)
      .get(c)
      .op('i32.shl')
      .op('i32.add')
      .tee(e)
      .get(p)
      .op('i32.lt_u')
      .if()
      .i32(4)
      .i32(0)
      .i32(0)
      .i32(0)
      .call(H.trap)
      .end();
    a.get(e);
    a.c.push(0x3f, 0);
    a.i32(16).op('i32.shl').op('i32.gt_u').if();
    a.get(e);
    a.c.push(0x3f, 0);
    a.i32(16).op('i32.shl').op('i32.sub').i32(65535).op('i32.add').i32(16).op('i32.shr_u').tee(c);
    a.c.push(0x3f, 0);
    a.get(c);
    a.c.push(0x3f, 0);
    a.op('i32.gt_u').op('select');
    a.c.push(0x40, 0);
    a.i32(-1).op('i32.eq').if();
    a.get(c);
    a.c.push(0x40, 0);
    a.i32(-1).op('i32.eq').if().i32(4).i32(0).i32(0).i32(0).call(H.trap).end().end().end();
    a.get(e).gset(gHeap).get(p);
  }
  const free = fn('free', ['i32', 'i32'], []);
  {
    const a = new Asm(free);
    const c = a.tmp('i32');
    a.i32(32)
      .get(1)
      .i32(16)
      .get(1)
      .i32(16)
      .op('i32.gt_u')
      .op('select')
      .i32(1)
      .op('i32.sub')
      .op('i32.clz')
      .op('i32.sub')
      .i32(2)
      .op('i32.shl')
      .set(c)
      .get(0)
      .get(c)
      .load(T.i32, FREE)
      .store(T.i32, 0)
      .get(c)
      .get(0)
      .store(T.i32, FREE);
  }
  const grow = fn('grow', ['i32', 'i32', 'i32', 'i32', 'i32'], ['i32', 'i32']);
  {
    // (ptr, len, cap, need, size) -> (ptr, cap)
    const a = new Asm(grow);
    const n = a.tmp('i32'),
      p = a.tmp('i32');
    a.get(2)
      .i32(2)
      .op('i32.mul')
      .tee(n)
      .i32(4)
      .get(n)
      .i32(4)
      .op('i32.gt_s')
      .op('select')
      .tee(n)
      .get(3)
      .get(n)
      .get(3)
      .op('i32.gt_s')
      .op('select')
      .set(n);
    a.get(n)
      .get(4)
      .op('i32.mul')
      .call(malloc)
      .set(p)
      .get(p)
      .get(0)
      .get(1)
      .get(4)
      .op('i32.mul')
      .copy()
      .get(2)
      .if()
      .get(0)
      .get(2)
      .get(4)
      .op('i32.mul')
      .call(free)
      .end()
      .get(p)
      .get(n);
  }
  const strCmp = fn('str_cmp', ['i32', 'i32', 'i32', 'i32'], ['i32']);
  {
    const a = new Asm(strCmp);
    const i = a.tmp('i32'),
      d = a.tmp('i32');
    const b = a.block();
    const l = a.loop();
    a.get(i).get(1).op('i32.ge_s').get(i).get(3).op('i32.ge_s').op('i32.or').brif(b);
    a.get(0)
      .get(i)
      .op('i32.add')
      .load(T.u8, 0)
      .get(2)
      .get(i)
      .op('i32.add')
      .load(T.u8, 0)
      .op('i32.sub')
      .tee(d)
      .if()
      .get(d)
      .op('return')
      .end();
    a.get(i).i32(1).op('i32.add').set(i).br(l).end().end();
    a.get(1).get(3).op('i32.sub');
  }
  const ck = new Map();
  const ckFn = (o, t) => {
    // checked arithmetic helpers
    const key = o + t.k;
    if (ck.has(key)) return ck.get(key);
    const w = wt(t);
    const f = fn(`checked ${o}`, [w, w, 'i32'], [w]);
    ck.set(key, f);
    const a = new Asm(f);
    const r = a.tmp(w);
    const ov = () => a.if().i32({ '+': 1, '-': 2, '*': 3 }[o]).i32(0).i32(0).get(2).call(H.trap).end();
    const zero = () => {
      a.get(1)
        .op(w + '.eqz')
        .if()
        .i32(0)
        .i32(0)
        .i32(0)
        .get(2)
        .call(H.trap)
        .end();
    };
    if (o === '/' || o === '%') {
      zero();
      if (t.signed) {
        a.get(1)
          [w](-1)
          .op(w + '.eq')
          .if();
        if (o === '/')
          a[w](0)
            .get(0)
            .op(w + '.sub');
        else a[w](0);
        a.op('return').end();
      }
      a.get(0)
        .get(1)
        .op(`${w}.${o === '/' ? 'div' : 'rem'}_${t.signed ? 's' : 'u'}`);
      return f;
    }
    if (o === '*' && w === 'i32') {
      const q = a.tmp('i64');
      a.get(0)
        .op('i64.extend_i32_s')
        .get(1)
        .op('i64.extend_i32_s')
        .op('i64.mul')
        .tee(q)
        .op('i32.wrap_i64')
        .tee(r)
        .op('i64.extend_i32_s')
        .get(q)
        .op('i64.ne');
      ov();
      a.get(r);
      return f;
    }
    if (o === '*') {
      a.get(0).get(1).op('i64.mul').set(r);
      a.get(0).op('i64.eqz').op('i32.eqz').if();
      a.get(0)
        .i64(-1)
        .op('i64.eq')
        .if()
        .get(1)
        .i64(-(2n ** 63n))
        .op('i64.eq');
      ov();
      a.else().get(r).get(0).op('i64.div_s').get(1).op('i64.ne');
      ov();
      a.end().end().get(r);
      return f;
    }
    a.get(0)
      .get(1)
      .op(`${w}.${o === '+' ? 'add' : 'sub'}`)
      .set(r);
    if (o === '+')
      a.get(0)
        .get(r)
        .op(w + '.xor')
        .get(1)
        .get(r)
        .op(w + '.xor');
    else
      a.get(0)
        .get(1)
        .op(w + '.xor')
        .get(0)
        .get(r)
        .op(w + '.xor');
    a.op(w + '.and')
      [w](0)
      .op(w + '.lt_s');
    ov();
    a.get(r);
    return f;
  };
  // Copy and free for list types.
  const dropF = new Map(),
    cloneF = new Map();
  const dropFn = (t) => {
    const e = el(t);
    const k = heap(e) ? t : lay(e).size;
    if (dropF.has(k)) return dropF.get(k);
    const f = fn('drop', ['i32', 'i32', 'i32'], []);
    dropF.set(k, f);
    const a = new Asm(f);
    const L = lay(e);
    a.get(2).if();
    if (heap(e)) {
      const i = a.tmp('i32'),
        p = a.tmp('i32');
      a.get(0).set(p);
      const b = a.block(),
        l = a.loop();
      a.get(i).get(1).op('i32.ge_s').brif(b);
      dropMem(a, e, p, 0);
      a.get(p).i32(L.size).op('i32.add').set(p).get(i).i32(1).op('i32.add').set(i).br(l).end().end();
    }
    a.get(0).get(2).i32(L.size).op('i32.mul').call(free).end();
    return f;
  };
  const dropMem = (a, t, p, base) => {
    // free what a value at address p owns
    const ls = lay(t).ls;
    const go = (t, i) => {
      if (t === T.str || t.k === 'arr') {
        for (let j = 0; j < 3; j++) a.get(p).load(T.i32, base + ls[i + j].off);
        a.call(dropFn(t));
      } else if (t.k === 'struct') t.fields.forEach((f, k) => heap(f.t) && go(f.t, i + fieldBase(t, k)));
    };
    go(t, 0);
  };
  const cloneFn = (t) => {
    const e = el(t);
    const k = heap(e) ? t : lay(e).size;
    if (cloneF.has(k)) return cloneF.get(k);
    const f = fn('clone', ['i32', 'i32', 'i32'], ['i32', 'i32', 'i32']);
    cloneF.set(k, f);
    const a = new Asm(f);
    const L = lay(e);
    const n = a.tmp('i32');
    a.get(1)
      .op('i32.eqz')
      .if()
      .i32(0)
      .i32(0)
      .i32(0)
      .op('return')
      .end()
      .get(1)
      .i32(L.size)
      .op('i32.mul')
      .call(malloc)
      .set(n);
    if (!heap(e)) a.get(n).get(0).get(1).i32(L.size).op('i32.mul').copy();
    else {
      const i = a.tmp('i32'),
        p = a.tmp('i32'),
        q = a.tmp('i32');
      a.get(0).set(p).get(n).set(q);
      const b = a.block(),
        l = a.loop();
      a.get(i).get(1).op('i32.ge_s').brif(b);
      a.get(q).get(p).i32(L.size).copy();
      const go = (t, x) => {
        if (t === T.str || t.k === 'arr') {
          const r = [0, 1, 2].map(() => a.tmp('i32'));
          for (let j = 0; j < 3; j++) a.get(p).load(T.i32, L.ls[x + j].off);
          a.call(cloneFn(t)).set(r[2]).set(r[1]).set(r[0]);
          for (let j = 0; j < 3; j++)
            a.get(q)
              .get(r[j])
              .store(T.i32, L.ls[x + j].off);
        } else if (t.k === 'struct') t.fields.forEach((f, k) => heap(f.t) && go(f.t, x + fieldBase(t, k)));
      };
      go(e, 0);
      a.get(p)
        .i32(L.size)
        .op('i32.add')
        .set(p)
        .get(q)
        .i32(L.size)
        .op('i32.add')
        .set(q)
        .get(i)
        .i32(1)
        .op('i32.add')
        .set(i)
        .br(l)
        .end()
        .end();
    }
    a.get(n).get(1).get(1);
    return f;
  };

  // ---- functions ----
  const fnMap = new Map();
  const gBase = new Map();
  for (const g of prog.globals) {
    gBase.set(g, globals.length);
    leavesOf(g.t).forEach((l) => wglob(wt(l)));
  }
  for (const f of prog.fns) {
    const ps = f.params.flatMap((p) => leavesOf(p.t).map(wt));
    const rs = [
      ...leavesOf(f.ret).map(wt),
      ...f.params.filter((p) => p.mode === 'mut').flatMap((p) => leavesOf(p.t).map(wt)),
    ];
    fnMap.set(f, fn(f.name, ps, rs));
  }
  for (const f of prog.fns) body(f, new Asm(fnMap.get(f)));

  function body(f, a) {
    const base = new Map();
    let n = 0;
    for (const p of f.params) {
      base.set(p, n);
      n += leavesOf(p.t).length;
    }
    for (const l of f.locals)
      if (!base.has(l) && l.t.k !== 'err') {
        base.set(l, a.f.nparams + a.f.locals.length);
        leavesOf(l.t).forEach((x) => a.f.locals.push(wt(x)));
      }
    const muts = f.params.filter((p) => p.mode === 'mut');
    const outs = () => muts.forEach((p) => leavesOf(p.t).forEach((_, i) => a.get(base.get(p) + i)));
    // A place is a run of locals, of globals, or an address in memory plus leaf offsets.
    const place = (e) => {
      if (e.op === 'loc') return { k: 'loc', i: base.get(e.l), t: e.t };
      if (e.op === 'glob') return { k: 'glob', i: gBase.get(e.g), t: e.t };
      if (e.op === 'fld' || (e.op === 'comp' && e.sw.length === 1)) {
        const p = place(e.e);
        const o = e.op === 'fld' ? fieldBase(e.e.t, e.i) : e.sw[0];
        return p.k === 'mem'
          ? { k: 'mem', p: p.p, ls: p.ls.slice(o, o + leavesOf(e.t).length), t: e.t }
          : { k: p.k, i: p.i + o, t: e.t };
      }
      if (e.op === 'idx') {
        const p = place(e.a);
        const L = lay(e.t);
        const ad = a.tmp('i32');
        if (e.safe) {
          rd(p, 0);
          ex(e.i);
        } else {
          const i = a.tmp('i32');
          ex(e.i);
          a.set(i);
          a.get(i);
          rd(p, 1);
          a.op('i32.ge_u').if().i32(5).get(i);
          rd(p, 1);
          a.i32(loc(e.tok)).call(H.trap).end();
          rd(p, 0);
          a.get(i);
        }
        if (L.size > 1) a.i32(L.size).op('i32.mul');
        a.op('i32.add').set(ad);
        return { k: 'mem', p: ad, ls: L.ls, t: e.t };
      }
      // Not stored anywhere: evaluate it into fresh locals.
      ex(e);
      const ls = leavesOf(e.t);
      const ts = ls.map((x) => a.tmp(wt(x)));
      if (ts.length) {
        for (let i = ts.length - 1; i >= 0; i--) a.set(ts[i]);
      }
      return { k: 'loc', i: ts[0] ?? 0, t: e.t };
    };
    const rd = (p, j) =>
      p.k === 'loc'
        ? a.get(p.i + j)
        : p.k === 'glob'
          ? a.gget(p.i + j)
          : a.get(p.p).load(p.ls[j].t, p.ls[j].off);
    const read = (p) => leavesOf(p.t).forEach((_, j) => rd(p, j));
    const wr = (p, j, val) => {
      if (p.k === 'loc') {
        val();
        a.set(p.i + j);
      } else if (p.k === 'glob') {
        val();
        a.gset(p.i + j);
      } else {
        a.get(p.p);
        val();
        a.store(p.ls[j].t, p.ls[j].off);
      }
    };
    const write = (p) => {
      const ls = leavesOf(p.t);
      if (p.k === 'mem') {
        const ts = ls.map((l) => a.tmp(wt(l)));
        for (let j = ls.length - 1; j >= 0; j--) a.set(ts[j]);
        ls.forEach((_, j) => wr(p, j, () => a.get(ts[j])));
      } else for (let j = ls.length - 1; j >= 0; j--) p.k === 'loc' ? a.set(p.i + j) : a.gset(p.i + j);
    };
    const zero = (p) => leavesOf(p.t).forEach((l, j) => wr(p, j, () => a.zero(l)));
    const dropP = (p) => {
      const go = (t, i) => {
        if (t === T.str || t.k === 'arr') {
          for (let j = 0; j < 3; j++) rd(p, i + j);
          a.call(dropFn(t));
        } else if (t.k === 'struct') t.fields.forEach((f, k) => heap(f.t) && go(f.t, i + fieldBase(t, k)));
      };
      go(p.t, 0);
      zero(p);
    };
    const cloneP = (p) => {
      const go = (t, i) => {
        if (t === T.str || t.k === 'arr') {
          for (let j = 0; j < 3; j++) rd(p, i + j);
          a.call(cloneFn(t));
        } else if (t.k === 'struct') {
          let o = i;
          t.fields.forEach((f) => {
            go(f.t, o);
            o += leavesOf(f.t).length;
          });
        } else leavesOf(t).forEach((_, j) => rd(p, i + j));
      };
      go(p.t, 0);
    };
    const hold = (e) => {
      const w = wt(e.t);
      const t = a.tmp(w);
      ex(e);
      a.set(t);
      return t;
    };
    const scr = (p) => {
      const n = a.tmp('i32');
      a.set(n);
      append(
        p,
        () => a.i32(SCRATCH),
        () => a.get(n),
      );
    };
    const append = (p, ptr, len) => {
      a.get;
      const need = a.tmp('i32'),
        q = a.tmp('i32'),
        n = a.tmp('i32');
      ptr();
      a.set(q);
      len();
      a.set(n);
      a.get(n).if();
      rd(p, 1);
      a.get(n).op('i32.add').tee(need);
      rd(p, 2);
      a.op('i32.gt_s').if();
      rd(p, 0);
      rd(p, 1);
      rd(p, 2);
      a.get(need).i32(1).call(grow);
      const c = a.tmp('i32'),
        r = a.tmp('i32');
      a.set(c).set(r);
      wr(p, 0, () => a.get(r));
      wr(p, 2, () => a.get(c));
      a.end();
      rd(p, 0);
      rd(p, 1);
      a.op('i32.add').get(q).get(n).copy();
      wr(p, 1, () => a.get(need));
      a.end();
    };
    const own1 = (p, sz) => {
      rd(p, 2);
      a.op('i32.eqz');
      rd(p, 1);
      a.i32(0).op('i32.ne').op('i32.and').if();
      rd(p, 0);
      rd(p, 1);
      rd(p, 2);
      rd(p, 1);
      a.i32(sz).call(grow);
      const c = a.tmp('i32'),
        r = a.tmp('i32');
      a.set(c).set(r);
      wr(p, 0, () => a.get(r));
      wr(p, 2, () => a.get(c));
      a.end();
    };

    function cst(v, t) {
      if (t === T.bool) return a.i32(v ? 1 : 0);
      const w = wt(t);
      return a[w](v);
    }
    function ex(e) {
      const t = e.t;
      switch (e.op) {
        case 'const':
          if (t !== T.void && t !== T.never) cst(e.v, t);
          return;
        case 'str': {
          const [p, n] = constStr(e.v);
          a.i32(p).i32(n).i32(0);
          return;
        }
        case 'blob':
          a.i32(constBlob(e.data)).i32(e.data.length).i32(0);
          return;
        case 'loc':
        case 'glob':
        case 'fld':
        case 'idx':
          read(place(e));
          return;
        case 'comp':
          if (e.sw.length === 1) read(place(e));
          else {
            const p = place(e.e);
            e.sw.forEach((j) => rd(p, j));
          }
          return;
        case 'mk':
          e.args.forEach((x, i) => (x ? ex(x) : leavesOf(t.fields[i].t).forEach((l) => a.zero(l))));
          return;
        case 'vec':
          e.args.forEach(ex);
          return;
        case 'list': {
          const n = e.els.length;
          if (!n) {
            a.i32(0).i32(0).i32(0);
            return;
          }
          const L = lay(t.el);
          const p = a.tmp('i32');
          a.i32(n * L.size)
            .call(malloc)
            .set(p);
          e.els.forEach((x, i) => {
            if (L.ls.length === 1) {
              a.get(p);
              ex(x);
              a.store(L.ls[0].t, i * L.size + L.ls[0].off);
              return;
            }
            ex(x);
            const ts = L.ls.map((l) => a.tmp(wt(l.t)));
            for (let j = ts.length - 1; j >= 0; j--) a.set(ts[j]);
            L.ls.forEach((l, j) =>
              a
                .get(p)
                .get(ts[j])
                .store(l.t, i * L.size + l.off),
            );
          });
          a.get(p).i32(n).i32(n);
          return;
        }
        case 'bin':
          bin(e);
          return;
        case 'cmp': {
          ex(e.a);
          ex(e.b);
          const q = e.a.t;
          const w = wt(q);
          const o = { '==': 'eq', '!=': 'ne', '<': 'lt', '<=': 'le', '>': 'gt', '>=': 'ge' }[e.o];
          a.op(
            `${w}.${o}${w[0] === 'i' && o.length === 2 && o !== 'eq' && o !== 'ne' ? (q.signed ? '_s' : '_u') : ''}`,
          );
          return;
        }
        case 'and':
          ex(e.a);
          a.if('i32');
          ex(e.b);
          a.else().i32(0).end();
          return;
        case 'or':
          ex(e.a);
          a.if('i32').i32(1).else();
          ex(e.b);
          a.end();
          return;
        case 'not':
          ex(e.e);
          a.op('i32.eqz');
          return;
        case 'neg':
          if (t.vec) {
            const p = place(e.e);
            for (let j = 0; j < t.vec; j++) {
              rd(p, j);
              a.op('f32.neg');
            }
          } else if (t.flt) {
            ex(e.e);
            a.op(wt(t) + '.neg');
          } else {
            a[wt(t)](0);
            ex(e.e);
            if (checked) a.i32(loc(e.tok)).call(ckFn('-', t));
            else a.op(wt(t) + '.sub');
          }
          return;
        case 'sel': {
          const ls = leavesOf(t);
          if (ls.length === 1) {
            ex(e.c);
            a.if(wt(t));
            ex(e.a);
            a.else();
            ex(e.b);
            a.end();
            return;
          }
          const ts = ls.map((l) => a.tmp(wt(l)));
          const st = () => {
            for (let j = ts.length - 1; j >= 0; j--) a.set(ts[j]);
          };
          ex(e.c);
          a.if();
          ex(e.a);
          st();
          a.else();
          ex(e.b);
          st();
          a.end();
          ts.forEach((x) => a.get(x));
          return;
        }
        case 'cast':
          ex(e.e);
          cast(e.e.t, t);
          return;
        case 'clone':
          cloneP(place(e.e));
          return;
        case 'take': {
          const p = place(e.e);
          read(p);
          zero(p);
          return;
        }
        case 'retag':
          ex(e.e);
          return;
        case 'call':
          call(e);
          return;
        case 'intr':
          intr(e);
          return;
        case 'parmap':
          parmap(e);
          return;
      }
      throw new Error('wasm: ' + e.op);
    }
    function cast(s, t) {
      const f = wt(s),
        w = wt(t);
      if (s.flt && t.int) {
        if (t === T.u8) {
          a.c.push(0xfc, f === 'f32' ? 0 : 2);
          const x = a.tmp('i32');
          a.set(x)
            .get(x)
            .i32(0)
            .get(x)
            .i32(0)
            .op('i32.gt_s')
            .op('select')
            .tee(x)
            .i32(255)
            .get(x)
            .i32(255)
            .op('i32.lt_s')
            .op('select');
          return;
        }
        a.c.push(0xfc, (w === 'i64' ? 4 : 0) + (f === 'f64' ? 2 : 0) + (t.signed ? 0 : 1));
        return;
      }
      if (t.flt) {
        if (s.flt) {
          if (f !== w) a.op(w === 'f64' ? 'f64.promote_f32' : 'f32.demote_f64');
        } else a.op(`${w}.convert_${f}_${s.signed ? 's' : 'u'}`);
        return;
      }
      if (f === 'i32' && w === 'i64') a.op(`i64.extend_i32_${s.signed ? 's' : 'u'}`);
      else if (f === 'i64' && w === 'i32') a.op('i32.wrap_i64');
      if (t === T.u8 && s !== T.u8) a.i32(255).op('i32.and');
    }
    function bin(e) {
      const { o, t } = e;
      const N = { '+': 'add', '-': 'sub', '*': 'mul', '/': 'div' };
      if (t.vec) {
        const p = place(e.a),
          q = place(e.b);
        for (let j = 0; j < t.vec; j++) {
          rd(p, e.a.t.vec ? j : 0);
          rd(q, e.b.t.vec ? j : 0);
          a.op('f32.' + N[o]);
        }
        return;
      }
      const w = wt(t);
      ex(e.a);
      ex(e.b);
      if (t.flt) {
        a.op(`${w}.${N[o]}`);
        return;
      }
      const cz = e.b.op === 'const' && e.b.v > 0n;
      if (o === '/' || o === '%') {
        if (cz) a.op(`${w}.${o === '/' ? 'div' : 'rem'}_${t.signed ? 's' : 'u'}`);
        else a.i32(loc(e.tok)).call(ckFn(o, t));
        return;
      }
      if (N[o]) {
        if (checked && t.signed) {
          a.i32(loc(e.tok)).call(ckFn(o, t));
          return;
        }
        a.op(`${w}.${N[o]}`);
      } else {
        if (t === T.u8 && '<<>>'.includes(o)) a.i32(7).op('i32.and');
        a.op(
          `${w}.${{ '&': 'and', '|': 'or', '^': 'xor', '<<': 'shl', '>>': t.signed ? 'shr_s' : 'shr_u' }[o]}`,
        );
      }
      if (t === T.u8) a.i32(255).op('i32.and');
    }
    function call(e) {
      const outs = [];
      e.args.forEach((x, i) => {
        if (e.f.params[i].mode === 'mut') {
          const p = place(x);
          outs.push(p);
          read(p);
        } else ex(x);
      });
      a.call(fnMap.get(e.f));
      for (let i = outs.length - 1; i >= 0; i--) write(outs[i]);
    }
    function parmap(e) {
      const n = hold(e.n);
      const L = lay(e.t.el);
      const cs = e.args.map(place);
      const p = a.tmp('i32'),
        i = a.tmp('i32'),
        q = a.tmp('i32');
      a.get(n).i32(0).op('i32.lt_s').if().i32(6).get(n).i32(0).i32(loc(e.tok)).call(H.trap).end();
      a.get(n).i32(L.size).op('i32.mul').call(malloc).tee(p).set(q).i32(0).set(i);
      const b = a.block(),
        l = a.loop();
      a.get(i).get(n).op('i32.ge_s').brif(b);
      cs.forEach(read);
      a.get(i).call(fnMap.get(e.f));
      write({ k: 'mem', p: q, ls: L.ls, t: e.t.el });
      a.get(q).i32(L.size).op('i32.add').set(q).get(i).i32(1).op('i32.add').set(i).br(l).end().end();
      a.get(p).get(n).get(n);
    }
    function intr(e) {
      const x = e.args,
        t = e.t,
        n = e.n;
      if (['sqrt', 'floor', 'ceil', 'trunc', 'abs'].includes(n)) {
        if (t.vec) {
          const p = place(x[0]);
          for (let j = 0; j < t.vec; j++) {
            rd(p, j);
            a.op('f32.' + n);
          }
        } else if (t.flt) {
          ex(x[0]);
          a.op(`${wt(t)}.${n}`);
        } else {
          const w = wt(t);
          const v = hold(x[0]);
          a[w](0)
            .get(v)
            .op(w + '.sub')
            .get(v)
            .get(v)
            [w](0)
            .op(w + (t.signed ? '.lt_s' : '.lt_u'))
            .op('select');
        }
        return;
      }
      if (n === 'min' || n === 'max') {
        const lt = (w, s) =>
          a.op(w + (n === 'min' ? '.lt' : '.gt') + (w[0] === 'i' ? (s ? '_s' : '_u') : ''));
        if (t.vec) {
          const p = place(x[0]),
            q = place(x[1]);
          for (let j = 0; j < t.vec; j++) {
            rd(p, j);
            rd(q, j);
            rd(p, j);
            rd(q, j);
            lt('f32');
            a.op('select');
          }
          return;
        }
        const p = hold(x[0]),
          q = hold(x[1]);
        a.get(p).get(q).get(p).get(q);
        lt(wt(t), t.signed);
        a.op('select');
        return;
      }
      switch (n) {
        case 'm64': {
          const id = ['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'exp', 'log', 'pow', 'atan2'].indexOf(
            e.fn,
          );
          a.i32(id);
          x.forEach(ex);
          a.call(x.length === 2 ? H.m2 : H.m1);
          return;
        }
        case 'splat': {
          const v = hold(x[0]);
          for (let j = 0; j < t.vec; j++) a.get(v);
          return;
        }
        case 'bits':
          ex(x[0]);
          a.op('i32.reinterpret_f32');
          return;
        case 'from_bits':
          ex(x[0]);
          a.op('f32.reinterpret_i32');
          return;
        case 'len':
          rd(place(x[0]), 1);
          return;
        case 'push': {
          const p = place(x[0]);
          const L = lay(el(x[0].t));
          ex(x[1]);
          const ts = L.ls.map((l) => a.tmp(wt(l.t)));
          for (let j = ts.length - 1; j >= 0; j--) a.set(ts[j]);
          rd(p, 1);
          rd(p, 2);
          a.op('i32.ge_s').if();
          rd(p, 0);
          rd(p, 1);
          rd(p, 2);
          rd(p, 1);
          a.i32(1).op('i32.add').i32(L.size).call(grow);
          const c = a.tmp('i32'),
            r = a.tmp('i32');
          a.set(c).set(r);
          wr(p, 0, () => a.get(r));
          wr(p, 2, () => a.get(c));
          a.end();
          const ad = a.tmp('i32');
          rd(p, 0);
          rd(p, 1);
          a.i32(L.size).op('i32.mul').op('i32.add').set(ad);
          L.ls.forEach((l, j) => a.get(ad).get(ts[j]).store(l.t, l.off));
          wr(p, 1, () => {
            rd(p, 1);
            a.i32(1).op('i32.add');
          });
          return;
        }
        case 'reserve': {
          const p = place(x[0]);
          const v = hold(x[1]);
          const s = lay(el(x[0].t)).size;
          a.get(v);
          rd(p, 2);
          a.op('i32.gt_s').if();
          rd(p, 0);
          rd(p, 1);
          rd(p, 2);
          a.get(v).i32(s).call(grow);
          const c = a.tmp('i32'),
            r = a.tmp('i32');
          a.set(c).set(r);
          wr(p, 0, () => a.get(r));
          wr(p, 2, () => a.get(c));
          a.end();
          return;
        }
        case 'pop': {
          const p = place(x[0]);
          const L = lay(el(x[0].t));
          rd(p, 1);
          a.op('i32.eqz').if().i32(7).i32(0).i32(0).i32(loc(e.tok)).call(H.trap).end();
          own1(p, L.size);
          wr(p, 1, () => {
            rd(p, 1);
            a.i32(1).op('i32.sub');
          });
          const ad = a.tmp('i32');
          rd(p, 0);
          rd(p, 1);
          a.i32(L.size).op('i32.mul').op('i32.add').set(ad);
          L.ls.forEach((l) => a.get(ad).load(l.t, l.off));
          return;
        }
        case 'swap': {
          const p = place(x[0]);
          const L = lay(el(x[0].t));
          own1(p, L.size);
          const i = hold(x[1]),
            j = hold(x[2]);
          for (const k of [i, j]) {
            a.get(k);
            rd(p, 1);
            a.op('i32.ge_u').if().i32(5).get(k);
            rd(p, 1);
            a.i32(loc(e.tok)).call(H.trap).end();
          }
          const A = a.tmp('i32'),
            B = a.tmp('i32');
          rd(p, 0);
          a.get(i).i32(L.size).op('i32.mul').op('i32.add').set(A);
          rd(p, 0);
          a.get(j).i32(L.size).op('i32.mul').op('i32.add').set(B);
          L.ls.forEach((l) => {
            const v = a.tmp(wt(l.t));
            a.get(A)
              .load(l.t, l.off)
              .set(v)
              .get(A)
              .get(B)
              .load(l.t, l.off)
              .store(l.t, l.off)
              .get(B)
              .get(v)
              .store(l.t, l.off);
          });
          return;
        }
        case 'clear': {
          const p = place(x[0]);
          rd(p, 2);
          a.if();
          wr(p, 1, () => a.i32(0));
          a.else();
          zero(p);
          a.end();
          return;
        }
        case 'fill': {
          const L = lay(t.el);
          const v = hold(x[0]);
          ex(x[1]);
          const ts = L.ls.map((l) => a.tmp(wt(l.t)));
          for (let j = ts.length - 1; j >= 0; j--) a.set(ts[j]);
          const p = a.tmp('i32'),
            q = a.tmp('i32'),
            i = a.tmp('i32');
          a.get(v).i32(0).op('i32.lt_s').if().i32(6).get(v).i32(0).i32(loc(e.tok)).call(H.trap).end();
          a.i32(0)
            .set(p)
            .get(v)
            .if()
            .get(v)
            .i32(L.size)
            .op('i32.mul')
            .call(malloc)
            .tee(p)
            .set(q)
            .i32(0)
            .set(i);
          const l = a.loop();
          L.ls.forEach((m, j) => a.get(q).get(ts[j]).store(m.t, m.off));
          a.get(q)
            .i32(L.size)
            .op('i32.add')
            .set(q)
            .get(i)
            .i32(1)
            .op('i32.add')
            .tee(i)
            .get(v)
            .op('i32.lt_s')
            .brif(l)
            .end()
            .end()
            .get(p)
            .get(v)
            .get(v);
          return;
        }
        case 'slice': {
          const p = place(x[0]);
          const s = lay(el(t)).size;
          const lo = hold(x[1]),
            hi = hold(x[2]);
          a.get(lo).i32(0).op('i32.lt_s').get(hi);
          rd(p, 1);
          a.op('i32.gt_s')
            .op('i32.or')
            .get(lo)
            .get(hi)
            .op('i32.gt_s')
            .op('i32.or')
            .if()
            .i32(8)
            .get(lo)
            .get(hi)
            .i32(loc(e.tok))
            .call(H.trap)
            .end();
          rd(p, 0);
          a.get(lo)
            .i32(s)
            .op('i32.mul')
            .op('i32.add')
            .get(hi)
            .get(lo)
            .op('i32.sub')
            .i32(1)
            .call(cloneFn(t === T.str ? T.str : t));
          return;
        }
        case 'str_append': {
          const p = place(x[0]);
          const q = place(x[1]);
          append(
            p,
            () => rd(q, 0),
            () => rd(q, 1),
          );
          return;
        }
        case 'str_eq':
        case 'str_cmp': {
          const p = place(x[0]),
            q = place(x[1]);
          if (n === 'str_eq') {
            rd(p, 1);
            rd(q, 1);
            a.op('i32.eq').if('i32');
          }
          rd(p, 0);
          rd(p, 1);
          rd(q, 0);
          rd(q, 1);
          a.call(strCmp);
          if (n === 'str_eq') a.op('i32.eqz').else().i32(0).end();
          return;
        }
        case 'fmt_int':
        case 'fmt_uint': {
          const p = place(x[0]);
          ex(x[1]);
          a.i32(n === 'fmt_uint' ? 1 : 0)
            .i32(SCRATCH)
            .call(H.fmti);
          scr(p);
          return;
        }
        case 'fmt_f32':
        case 'fmt_f64':
        case 'fmt_fix': {
          const p = place(x[0]);
          ex(x[1]);
          if (n === 'fmt_f32') a.op('f64.promote_f32');
          a.i32(n === 'fmt_f32' ? 1 : n === 'fmt_f64' ? 0 : 2);
          if (n === 'fmt_fix') ex(x[2]);
          else a.i32(0);
          a.i32(SCRATCH).call(H.fmt);
          scr(p);
          return;
        }
        case 'print':
        case 'eprint':
        case 'out': {
          const p = place(x[0]);
          rd(p, 0);
          rd(p, 1);
          a.i32(n === 'eprint' ? 2 : n === 'out' ? 3 : 1).call(H.print);
          return;
        }
        case 'panic': {
          const p = place(x[0]);
          rd(p, 0);
          rd(p, 1);
          a.i32(loc(e.tok)).call(H.panic).op('unreachable');
          return;
        }
        case 'now':
          a.i32(0).call(H.now);
          return;
        case 'unix':
          a.i32(1).call(H.now);
          return;
        case 'zone':
          a.i32(2).call(H.now);
          a.c.push(0xfc, 2); // to a whole number
          return;
        case 'str2f': {
          const p = place(x[0]);
          rd(p, 0);
          rd(p, 1);
          a.call(H.str2f);
          return;
        }
        case 'arg_count':
          a.call(H.argc);
          return;
        case 'read_file':
        case 'read_line':
        case 'arg': {
          const d = x[n === 'read_line' ? 0 : 1];
          const p = place(d);
          const r = a.tmp('i32');
          if (n === 'read_file') {
            const q = place(x[0]);
            rd(q, 0);
            rd(q, 1);
            a.i32(0);
          } else if (n === 'arg') {
            ex(x[0]);
            a.i32(0).i32(1);
          } else a.i32(0).i32(0).i32(2);
          a.call(H.open).set(r);
          a.get(r).i32(0).op('i32.gt_s').if();
          const b = a.tmp('i32');
          a.get(r).call(malloc).tee(b).call(H.fetch);
          append(
            p,
            () => a.get(b),
            () => a.get(r),
          );
          a.get(b).get(r).call(free).end();
          if (n !== 'arg') a.get(r).i32(0).op('i32.ge_s');
          return;
        }
        case 'write_file': {
          const p = place(x[0]),
            q = place(x[1]);
          rd(p, 0);
          rd(p, 1);
          rd(q, 0);
          rd(q, 1);
          a.call(H.save);
          return;
        }
      }
      throw new Error('wasm intrinsic ' + n);
    }
    function st(b) {
      for (const s of b)
        switch (s.op) {
          case 'let':
            ex(s.e);
            if (s.l.t !== T.never) write({ k: 'loc', i: base.get(s.l), t: s.l.t });
            break;
          case 'set': {
            const p = place(s.p);
            if (p.k === 'mem' && p.ls.length === 1) {
              a.get(p.p);
              ex(s.e);
              a.store(p.ls[0].t, p.ls[0].off);
            } else {
              ex(s.e);
              write(p);
            }
            break;
          }
          case 'ex':
            ex(s.e);
            leavesOf(s.e.t).forEach(() => a.op('drop'));
            break;
          case 'if':
            ex(s.c);
            a.if();
            st(s.a);
            if (s.b?.length) {
              a.else();
              st(s.b);
            }
            a.end();
            break;
          case 'loop': {
            const b = a.block(),
              l = a.loop(),
              c = a.block();
            a.loops.push({ b, c });
            st(s.body);
            a.loops.pop();
            a.end().br(l).end().end();
            break;
          }
          case 'for': {
            const i = base.get(s.l),
              w = wt(s.l.t);
            ex(s.a);
            a.set(i);
            const b = a.block(),
              l = a.loop();
            a.get(i);
            ex(s.b);
            a.op(`${w}.${s.incl ? 'gt' : 'ge'}_${s.l.t.signed ? 's' : 'u'}`).brif(b);
            const c = a.block();
            a.loops.push({ b, c });
            st(s.body);
            a.loops.pop();
            a.end()
              .get(i)
              [w](1)
              .op(w + '.add')
              .set(i)
              .br(l)
              .end()
              .end();
            break;
          }
          case 'blk':
            st(s.body);
            break;
          case 'br':
            a.br(a.loops[a.loops.length - 1].b);
            break;
          case 'cont':
            a.br(a.loops[a.loops.length - 1].c);
            break;
          case 'ret':
            if (s.e) ex(s.e);
            outs();
            a.op('return');
            break;
          case 'drop':
            dropP({ k: 'loc', i: base.get(s.l), t: s.l.t });
            break;
          case 'dropp':
            dropP(place(s.p));
            break;
          default:
            throw new Error('wasm stmt ' + s.op);
        }
    }
    st(f.body);
    if (f.ret !== T.void && f.ret !== T.never) a.op('unreachable');
    else outs();
  }

  // ---- exports ----
  const exports = [];
  const init = fn('init', [], []);
  {
    const a = new Asm(init);
    prog.globals.forEach((g) => {
      a.call(fnMap.get(g.init));
      const n = leavesOf(g.t).length;
      for (let i = n - 1; i >= 0; i--) a.gset(gBase.get(g) + i);
    });
  }
  exports.push(['init', init]);
  prog.roots.forEach((r, i) => exports.push([`root${i}`, fnMap.get(r)]));
  exports.push(['malloc', malloc]);
  exports.push(['free', free]);

  // ---- encode ----
  const all = funcs;
  all.forEach((f, i) => {
    f.idx = imports.length + i;
  });
  const out = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
  const sec = (id, b) => {
    out.push(id);
    uleb(b.length, out);
    for (let i = 0; i < b.length; i++) out.push(b[i]);
  };
  const vec = (xs, f) => {
    const b = [];
    uleb(xs.length, b);
    xs.forEach((x, i) => f(x, b, i));
    return b;
  };
  const nm = (s, b) => {
    const e = enc.encode(s);
    uleb(e.length, b);
    b.push(...e);
  };
  sec(
    1,
    vec(types, (t, b) => {
      b.push(0x60);
      uleb(t.ps.length, b);
      t.ps.forEach((p) => b.push(VT[p]));
      uleb(t.rs.length, b);
      t.rs.forEach((p) => b.push(VT[p]));
    }),
  );
  sec(
    2,
    vec(imports, (f, b) => {
      nm('h', b);
      nm(f.name, b);
      b.push(0);
      uleb(f.type, b);
    }),
  );
  sec(
    3,
    vec(all, (f, b) => uleb(f.type, b)),
  );
  const hb = (dataEnd + 15) & ~15;
  sec(5, [
    1,
    0,
    ...(() => {
      const b = [];
      uleb(Math.ceil((hb + 65536) / 65536), b);
      return b;
    })(),
  ]);
  sec(
    6,
    vec(globals, (t, b, i) => {
      b.push(VT[t], 1);
      if (t === 'i32') {
        b.push(0x41);
        sleb(i === gHeap ? hb : 0, b);
      } else if (t === 'i64') b.push(0x42, 0);
      else if (t === 'f32') b.push(0x43, 0, 0, 0, 0);
      else b.push(0x44, 0, 0, 0, 0, 0, 0, 0, 0);
      b.push(0x0b);
    }),
  );
  const gx = [];
  if (opt.exportGlobals)
    prog.globals.forEach((g, i) =>
      leavesOf(g.t).forEach((_, j) => gx.push([`g${i}_${j}`, gBase.get(g) + j])),
    );
  sec(
    7,
    vec([['memory', null], ...exports, ...gx], ([n, f], b) => {
      nm(n, b);
      if (typeof f === 'number') {
        b.push(3);
        uleb(f, b);
      } else if (f) {
        b.push(0);
        uleb(f.idx, b);
      } else b.push(2, 0);
    }),
  );
  sec(
    10,
    vec(all, (f, b) => {
      const c = [];
      const runs = [];
      for (const l of f.locals) {
        const r = runs[runs.length - 1];
        if (r && r[1] === l) r[0]++;
        else runs.push([1, l]);
      }
      uleb(runs.length, c);
      runs.forEach(([n, t]) => {
        uleb(n, c);
        c.push(VT[t]);
      });
      for (const x of f.code)
        if (typeof x === 'number') c.push(x);
        else uleb(x.ref.idx, c);
      c.push(0x0b);
      uleb(c.length, b);
      for (let i = 0; i < c.length; i++) b.push(c[i]);
    }),
  );
  const parts = [];
  if (data.length) {
    const heads = data.map(([at, bytes]) => {
      const b = [0, 0x41];
      sleb(at, b);
      b.push(0x0b);
      uleb(bytes.length, b);
      return b;
    });
    const count = [];
    uleb(data.length, count);
    out.push(11);
    uleb(count.length + data.reduce((n, [, b], i) => n + heads[i].length + b.length, 0), out);
    out.push(...count);
    parts.push(Uint8Array.from(out));
    data.forEach(([, b], i) => parts.push(Uint8Array.from(heads[i]), b));
    out.length = 0;
  }
  const names = [];
  nm('name', names);
  const sub = vec([...imports, ...all], (f, b, i) => {
    uleb(i, b);
    nm(f.name, b);
  });
  names.push(1);
  uleb(sub.length, names);
  for (const x of sub) names.push(x);
  sec(0, names);
  parts.push(Uint8Array.from(out));
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => (bytes.set(p, at), at + p.length), 0);
  return { bytes, locs };
}
