// The JavaScript side of a WebAssembly program: printing, number formatting,
// files and panics. Shared by the command line, the test runner, web builds and the playground.
export class Panic extends Error {
  constructor(msg, at, trace) {
    super(msg);
    this.at = at;
    this.trace = trace;
  }
}

export function fmtFloat(v, single) {
  if (v !== v) return 'nan';
  if (!isFinite(v)) return v < 0 ? '-inf' : 'inf';
  const neg = v < 0 || Object.is(v, -0) ? '-' : '';
  v = Math.abs(v);
  if (v < 1e7 && Number.isInteger(v)) return neg + v + '.0';
  let s;
  for (let p = 0; p < 17; p++) {
    s = v.toExponential(p);
    if (single ? Math.fround(Number(s)) === v : Number(s) === v) break;
  }
  const [m, x] = s.split('e');
  const d = m.replace('.', '');
  const e = Number(x);
  if (e >= -5 && e < 16) {
    if (e < 0) return neg + '0.' + '0'.repeat(-e - 1) + d;
    return neg + d.slice(0, e + 1).padEnd(e + 1, '0') + '.' + (d.slice(e + 1) || '0');
  }
  return neg + d[0] + (d.length > 1 ? '.' + d.slice(1) : '') + 'e' + e;
}
export function fmtFixed(v, n) {
  if (v !== v) return 'nan';
  if (!isFinite(v)) return v < 0 ? '-inf' : 'inf';
  n = Math.min(60, Math.max(0, n));
  const a = Math.abs(v);
  const k = a * 2 ** (n + 1);
  let s = a >= 1e21 ? BigInt(a).toString() + (n ? '.' + '0'.repeat(n) : '') : a.toFixed(n);
  if (
    Number.isInteger(k) &&
    Math.abs(k) < 2 ** 52 &&
    Number.isInteger(a * 10 ** n * 2) &&
    !Number.isInteger(a * 10 ** n)
  ) {
    const f = Math.floor(a * 10 ** n);
    s = ((f % 2 === 0 ? f : f + 1) / 10 ** n).toFixed(n);
  }
  return (v < 0 || Object.is(v, -0) ? '-' : '') + s;
}
const M1 = [Math.sin, Math.cos, Math.tan, Math.asin, Math.acos, Math.atan, Math.exp, Math.log];
const M2 = { 8: Math.pow, 9: Math.atan2 };
const TRAPS = [
  () => 'division by zero',
  () => 'number too large (overflow in +)',
  () => 'number too large (overflow in -)',
  () => 'number too large (overflow in *)',
  () => 'out of memory',
  (a, b) => `index ${a} is out of range for length ${b}`,
  () => "a list can't have a negative size",
  () => 'the list is empty',
  (a, b) => `slice ${a}..${b} is out of range`,
];

// io: { print(text, fd), bytes(u8array), read(path) -> Uint8Array|null, write(path, bytes) -> bool, line() -> string|null, args: [] }
export function host(io, locs, getMem) {
  const dec = new TextDecoder(),
    enc = new TextEncoder();
  let pending = null;
  const u8 = () => new Uint8Array(getMem().buffer);
  const text = (p, n) => dec.decode(u8().subarray(p, p + n));
  const put = (s, at) => {
    const b = enc.encode(s);
    u8().set(b, at);
    return b.length;
  };
  const trace = () => {
    const seen = [];
    for (const l of (new Error().stack || '').split('\n')) {
      const m = /^\s*(?:at )?(.+?) ?[(@].*wasm-function/.exec(l);
      if (m && !/^(root\d+|init|checked .|drop|clone|main)$/.test(m[1])) seen.push(m[1]);
    }
    return seen.slice(0, 12);
  };
  return {
    print: (p, n, fd) => (fd === 3 && io.bytes ? io.bytes(u8().slice(p, p + n)) : io.print(text(p, n), fd)),
    panic: (p, n, at) => {
      throw new Panic(text(p, n), locs[at - 1], trace());
    },
    trap: (c, a, b, at) => {
      throw new Panic(TRAPS[c](a, b), locs[at - 1], trace());
    },
    fmt: (v, mode, n, at) => put(mode === 2 ? fmtFixed(v, n) : fmtFloat(v, mode === 1), at),
    fmti: (v, u, at) => put((u ? BigInt.asUintN(64, v) : v).toString(), at),
    // 0: seconds on a steady clock, 1: seconds since 1970, 2: minutes east of UTC
    now: (k) =>
      k === 1
        ? (io.unix?.() ?? Date.now() / 1000)
        : k === 2
          ? (io.zone?.() ?? -new Date().getTimezoneOffset())
          : (io.now?.() ?? performance.now() / 1000),
    m1: (f, x) => M1[f](x),
    m2: (f, x, y) => M2[f](x, y),
    str2f: (p, n) => {
      const s = text(p, n);
      return n && n <= 60 && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s) ? Number(s) : NaN;
    },
    open: (p, n, kind) => {
      pending =
        kind === 0
          ? io.read?.(text(p, n))
          : kind === 1
            ? enc.encode(io.args?.[p] ?? '')
            : ((l) => (l == null ? null : enc.encode(l)))(io.line?.());
      return pending ? pending.length : -1;
    },
    fetch: (at) => {
      u8().set(pending, at);
      pending = null;
    },
    save: (p, n, q, m) => (io.write?.(text(p, n), u8().slice(q, q + m)) ? 1 : 0),
    argc: () => io.args?.length || 0,
  };
}
export function load(mod, locs, io) {
  let mem;
  const inst = new WebAssembly.Instance(mod, { h: host(io, locs, () => mem) });
  mem = inst.exports.memory;
  return inst;
}
