// Diagnostics: every problem Curtain reports goes through here, so the terminal,
// the playground and AI agents (--json) all see the same facts.

export class Diag extends Error {
  constructor(code, msg, tok, extra = {}) {
    super(msg);
    this.code = code;
    this.tok = tok;
    this.hint = extra.hint;
    this.fix = extra.fix;
    this.note = extra.note;
  }
}

export function lineCol(src, pos) {
  let line = 1,
    last = -1;
  for (let i = 0; i < pos && i < src.length; i++)
    if (src[i] === '\n') {
      line++;
      last = i;
    }
  return { line, col: pos - last };
}

// Edit distance with swaps, used for "did you mean".
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return d[a.length][b.length];
}

export function closest(name, names) {
  let best = null,
    bd = Infinity;
  for (const n of new Set(names)) {
    if (n === name) continue;
    const d = n.toLowerCase() === name.toLowerCase() ? 0.5 : distance(name, n);
    if (d < bd) {
      bd = d;
      best = n;
    }
  }
  return bd <= Math.max(1, Math.floor(name.length / 3)) ? best : null;
}

// files: Map(name -> source). Returns a plain object that is safe to print or serialise.
export function describe(d, files) {
  const t = d.tok || { file: [...files.keys()][0] || '?', pos: 0, end: 0 };
  const src = files.get(t.file) || '';
  const { line, col } = lineCol(src, t.pos);
  return {
    code: d.code,
    message: d.message,
    file: t.file,
    line,
    col,
    length: Math.max(1, (t.end || t.pos + 1) - t.pos),
    source: src.split('\n')[line - 1] || '',
    ...(d.hint ? { hint: d.hint } : {}),
    ...(d.note ? { note: d.note } : {}),
    ...(d.fix ? { fix: d.fix } : {}),
  };
}

export function render(o, color = true) {
  const c = (n, s) => (color ? `\x1b[${n}m${s}\x1b[0m` : s);
  const ln = String(o.line),
    pad = ' '.repeat(ln.length);
  const src = o.source.replace(/\t/g, ' ');
  const len = Math.max(1, Math.min(o.length, src.length - o.col + 2));
  let s = `${c('1;31', 'error')} ${c('2', '[' + o.code + ']')} ${c('1', o.message)}\n`;
  s += `${pad} ${c('36', '-->')} ${o.file}:${o.line}:${o.col}\n${pad} ${c('36', '|')}\n`;
  s += `${c('36', ln + ' |')} ${src}\n${pad} ${c('36', '|')} ${' '.repeat(o.col - 1)}${c('1;31', '^'.repeat(len))}\n`;
  if (o.hint) s += `${pad} ${c('32', 'help:')} ${o.hint}\n`;
  if (o.note) s += `${pad} ${c('34', 'note:')} ${o.note}\n`;
  return s;
}
