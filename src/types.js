// Types are interned: two types are equal exactly when they are the same object.
const table = new Map();
const mk = (key, props) => {
  let t = table.get(key);
  if (!t) {
    t = { key, ...props };
    table.set(key, t);
  }
  return t;
};

const prim = (k, p = {}) => mk(k, { k, ...p });
export const T = {
  void: prim('void'),
  never: prim('never'),
  err: prim('err'),
  bool: prim('bool'),
  str: prim('str', { heap: true }),
  i32: prim('i32', { num: 1, int: 1, signed: 1, bits: 32 }),
  i64: prim('i64', { num: 1, int: 1, signed: 1, bits: 64 }),
  u8: prim('u8', { num: 1, int: 1, bits: 8 }),
  u32: prim('u32', { num: 1, int: 1, bits: 32 }),
  u64: prim('u64', { num: 1, int: 1, bits: 64 }),
  f32: prim('f32', { num: 1, flt: 1, bits: 32 }),
  f64: prim('f64', { num: 1, flt: 1, bits: 64 }),
  vec2: prim('vec2', { vec: 2 }),
  vec3: prim('vec3', { vec: 3 }),
  vec4: prim('vec4', { vec: 4 }),
  // Literals before their type is decided.
  ilit: prim('ilit', { num: 1, int: 1, lit: 1 }),
  flit: prim('flit', { num: 1, flt: 1, lit: 1 }),
};
export const PRIMS = ['bool', 'str', 'i32', 'i64', 'u8', 'u32', 'u64', 'f32', 'f64', 'vec2', 'vec3', 'vec4'];
export const vecT = (n) => T['vec' + n];
export const arr = (el) => mk(`[${el.key}]`, { k: 'arr', el, heap: true });
export const resetTypes = () => {
  for (const [k, t] of table) if (t.k === 'struct' || t.k === 'arr' || t.k === 'lam') table.delete(k);
};
export const findType = (key) => table.get(key);
export const newStruct = (key, props) => mk(key, { k: 'struct', fields: [], ...props });
export const lamType = (lam) => mk('lam#' + lam.id, { k: 'lam', lam });

// Does a value of this type own memory?
export function heap(t) {
  if (t.heap !== undefined) return t.heap;
  if (t.k !== 'struct') return false;
  if (!t.done) return true;
  t.heap = false; // guards against cycles, which can only go through arrays (and those are heap already)
  return (t.heap = t.fields.some((f) => heap(f.t)));
}

// `(a, b)` is a struct called Tuple2 whose fields are named 0 and 1.
export const isMap = (t) => t.name === 'Map' && !!t.decl?.std;
export const isTuple = (t) => t.k === 'struct' && /^Tuple[234]$/.test(t.name);

export function show(t) {
  if (!t) return '?';
  switch (t.k) {
    case 'ilit':
      return 'whole number';
    case 'flit':
      return 'number';
    case 'arr':
      return `[${show(t.el)}]`;
    case 'struct':
      return t.name === 'Option'
        ? show(t.args[0]) + '?'
        : isTuple(t)
          ? `(${t.args.map(show).join(', ')})`
          : t.name === 'Var'
            ? 'f32'
            : t.args.length
              ? `${t.name}<${t.args.map(show).join(', ')}>`
              : t.name;
    case 'lam':
      return 'function';
    case 'void':
      return 'nothing';
    default:
      return t.k;
  }
}
