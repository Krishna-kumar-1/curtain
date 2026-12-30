// Lexer: source text -> tokens. Newlines matter in Curtain, so each token
// remembers whether a line break came before it (`nl`).
import { Diag } from './diag.js';

export const KEYWORDS = new Set([
  'fn',
  'let',
  'var',
  'const',
  'struct',
  'enum',
  'if',
  'else',
  'while',
  'for',
  'in',
  'match',
  'return',
  'break',
  'continue',
  'true',
  'false',
  'use',
  'mut',
  'assert',
]);

// Unit suffixes turn into plain numbers, so `45deg` is radians and `250ms` is seconds.
export const UNITS = {
  deg: Math.PI / 180,
  turn: 2 * Math.PI,
  s: 1,
  ms: 0.001,
  fps: 1,
  hz: 1,
  khz: 1000,
  px: 1,
  bpm: 1 / 60,
};

const OPS = [
  '..=',
  '<<=',
  '>>=',
  '->',
  '=>',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '??',
  '..',
  '<<',
  '>>',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '|=',
  '&=',
  '^=',
  '+',
  '-',
  '*',
  '/',
  '%',
  '<',
  '>',
  '=',
  '!',
  '&',
  '|',
  '^',
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  ',',
  '.',
  ':',
  '?',
  ';',
  '@',
];

const ESC = { n: '\n', t: '\t', r: '\r', 0: '\0', '\\': '\\', '"': '"', "'": "'", '{': '{', '}': '}' };

export function lex(src, file, base = 0, end = src.length) {
  const toks = [];
  let i = base,
    nl = false,
    doc = null;
  const at = (pos, e) => ({ file, pos, end: e });
  const push = (k, v, pos, extra) => {
    toks.push({ k, v, file, pos, end: i, nl, doc, ...extra });
    nl = false;
    doc = null;
  };
  const isId = (c) => /[A-Za-z_\u0080-\uffff]/.test(c || '');
  const isDg = (c) => c >= '0' && c <= '9';

  while (i < end) {
    const c = src[i],
      p = i;
    if (c === '\n') {
      nl = true;
      i++;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      let e = src.indexOf('\n', i);
      if (e < 0 || e > end) e = end;
      if (src[i + 2] === '/') doc = (doc ? doc + '\n' : '') + src.slice(i + 3, e).trim();
      i = e;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2);
      if (e < 0 || e >= end)
        throw new Diag('E001', 'this comment is never closed', at(p, p + 2), {
          hint: 'add `*/` at the end of the comment',
        });
      if (src.slice(i, e).includes('\n')) nl = true;
      i = e + 2;
      continue;
    }
    if (isDg(c) || (c === '.' && isDg(src[i + 1]) && !isDg(src[i - 1]) && src[i - 1] !== '.')) {
      if (c === '0' && /[xXbB]/.test(src[i + 1]) && /[0-9a-fA-F]/.test(src[i + 2] || '')) {
        const hex = /[xX]/.test(src[i + 1]);
        i += 2;
        const s = i;
        while (i < end && (hex ? /[0-9a-fA-F_]/ : /[01_]/).test(src[i])) i++;
        push('int', BigInt((hex ? '0x' : '0b') + src.slice(s, i).replace(/_/g, '')), p);
        continue;
      }
      let isF = false;
      while (isDg(src[i]) || src[i] === '_') i++;
      if (src[i] === '.' && isDg(src[i + 1])) {
        isF = true;
        i++;
        while (isDg(src[i]) || src[i] === '_') i++;
      }
      if (
        /[eE]/.test(src[i] || '') &&
        (isDg(src[i + 1]) || (/[+-]/.test(src[i + 1] || '') && isDg(src[i + 2])))
      ) {
        isF = true;
        i += 2;
        while (isDg(src[i])) i++;
      }
      const text = src.slice(p, i).replace(/_/g, '');
      if (!isF && src[i] === 'x' && isDg(src[i + 1])) {
        // 1280x720
        i++;
        const s = i;
        while (isDg(src[i])) i++;
        push('size', [parseInt(text), parseInt(src.slice(s, i))], p);
        continue;
      }
      if (isId(src[i])) {
        const s = i;
        while (isId(src[i]) || isDg(src[i])) i++;
        const u = src.slice(s, i);
        if (!(u in UNITS))
          throw new Diag('E002', `unknown unit \`${u}\` after a number`, at(s, i), {
            hint: `units are: ${Object.keys(UNITS).join(', ')}. To multiply, write \`${text} * ${u}\``,
          });
        const v = Number(text) * UNITS[u];
        if (!isF && UNITS[u] === 1) push('int', BigInt(text), p);
        else push('float', v, p);
        continue;
      }
      if (isF) push('float', Number(text), p);
      else push('int', BigInt(text), p);
      continue;
    }
    if (isId(c)) {
      while (i < end && (isId(src[i]) || isDg(src[i]))) i++;
      const w = src.slice(p, i);
      push(KEYWORDS.has(w) ? 'kw' : 'id', w, p);
      continue;
    }
    if (c === '"') {
      const parts = lexString();
      push('str', parts, p);
      continue;
    }
    if (c === "'") {
      i++;
      let ch = src[i];
      if (ch === '\\') {
        i++;
        ch = ESC[src[i]];
      }
      i++;
      if (src[i] !== "'" || ch === undefined || ch.charCodeAt(0) > 127)
        throw new Diag('E003', 'a character in single quotes must be exactly one ASCII character', at(p, i), {
          hint: 'use double quotes for text: "hello"',
        });
      i++;
      push('int', BigInt(ch.charCodeAt(0)), p, { byte: true });
      continue;
    }
    const o = OPS.find((o) => src.startsWith(o, i));
    if (!o) throw new Diag('E004', `unexpected character \`${c}\``, at(p, p + 1));
    i += o.length;
    push('op', o, p);
  }
  i = end;
  toks.push({ k: 'eof', v: 'end of file', file, pos: end, end, nl: true });
  return toks;

  // From an opening quote to just past its closing one, stepping over `{ }` and the text inside those.
  function skipText(j) {
    let depth = 0;
    for (j++; j < end && src[j] !== '\n'; j++) {
      const x = src[j];
      if (x === '\\') j++;
      else if (x === '{') depth++;
      else if (x === '}' && depth) depth--;
      else if (x === '"') {
        if (!depth) return j + 1;
        j = skipText(j) - 1;
      }
    }
    return j;
  }
  function lexString() {
    const start = i;
    i++;
    const parts = [];
    let s = '';
    for (;;) {
      if (i >= end || src[i] === '\n')
        throw new Diag('E005', 'this text is never closed', at(start, i), { hint: 'add a `"` at the end' });
      const ch = src[i];
      if (ch === '"') {
        i++;
        break;
      }
      if (ch === '\\') {
        const e = src[i + 1];
        if (e === 'x') {
          s += String.fromCharCode(parseInt(src.slice(i + 2, i + 4), 16));
          i += 4;
          continue;
        }
        const u = e === 'u' && /^\{([0-9a-fA-F]{1,6})\}/.exec(src.slice(i + 2, i + 10));
        if (u && parseInt(u[1], 16) < 0x110000) {
          s += String.fromCodePoint(parseInt(u[1], 16));
          i += 2 + u[0].length;
          continue;
        }
        if (!(e in ESC))
          throw new Diag('E006', `unknown escape \`\\${e}\``, at(i, i + 2), {
            hint: 'escapes are \\n \\t \\r \\0 \\\\ \\" \\{ \\} \\xNN \\u{1F600}',
          });
        s += ESC[e];
        i += 2;
        continue;
      }
      if (ch === '{') {
        const st = i + 1;
        let depth = 1,
          j = st,
          fmtAt = -1;
        while (j < end && depth > 0) {
          const x = src[j];
          if (x === '\n') break;
          if (x === '"') {
            j = skipText(j);
            continue;
          } else if (x === "'" && src[j + 1] === '\\' && src[j + 3] === "'") {
            j += 4;
            continue;
          } else if (x === "'" && src[j + 2] === "'") {
            j += 3;
            continue;
          } else if ('{(['.includes(x)) depth++;
          else if ('})]'.includes(x)) depth--;
          else if (x === ':' && depth === 1 && /[.0-9<>]/.test(src[j + 1] || '')) fmtAt = j;
          j++;
        }
        if (depth > 0)
          throw new Diag('E007', 'this `{` inside the text is never closed', at(i, i + 1), {
            hint: 'close it with `}`, or write `\\{` for a plain brace',
          });
        const e = fmtAt >= 0 ? fmtAt : j - 1;
        if (!src.slice(st, e).trim())
          throw new Diag('E007', 'empty `{}` inside text', at(i, j), {
            hint: 'put a value inside, like {name}, or write `\\{` for a plain brace',
          });
        if (s) parts.push({ s });
        s = '';
        parts.push({ pos: st, end: e, fmt: fmtAt >= 0 ? src.slice(fmtAt + 1, j - 1) : null });
        i = j;
        continue;
      }
      s += ch;
      i++;
    }
    if (s || !parts.length) parts.push({ s });
    return parts;
  }
}
