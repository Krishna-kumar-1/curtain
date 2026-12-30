// Parser: tokens -> syntax tree. A syntax error only loses the declaration it is in;
// the parser then carries on, so one slip never hides the rest of the file.
import { Diag, closest } from './diag.js';
import { lex, KEYWORDS } from './lexer.js';

const BIN = {
  '||': 2,
  '&&': 3,
  '==': 4,
  '!=': 4,
  '<': 4,
  '<=': 4,
  '>': 4,
  '>=': 4,
  '??': 5,
  '|': 6,
  '^': 6,
  '&': 7,
  '<<': 8,
  '>>': 8,
  '+': 9,
  '-': 9,
  '*': 10,
  '/': 10,
  '%': 10,
};
const ASSIGN = new Set(['=', '+=', '-=', '*=', '/=', '%=', '|=', '&=', '^=', '<<=', '>>=']);
const DECL = new Set(['fn', 'const', 'struct', 'enum', 'use', 'op', 'test', 'film', 'var']);

export function parse(src, file, onError) {
  const errors = [];
  const fail = (d) => {
    errors.push(d);
    onError && onError(d);
  };
  let toks;
  try {
    toks = lex(src, file);
  } catch (e) {
    if (!(e instanceof Diag)) throw e;
    fail(e);
    return { decls: [], errors, lost: [], broken: true };
  }
  const p = new Parser(src, file, toks);
  p.fail = fail;
  const lost = [];
  const decls = [];
  while (p.t.k !== 'eof') {
    const s = p.i;
    try {
      decls.push(p.decl());
    } catch (e) {
      if (!(e instanceof Diag)) throw e;
      fail(e);
      for (let j = s; j < s + 3 && toks[j]; j++) if (toks[j].k === 'id') lost.push(toks[j].v); // names we could not read
      if (p.i === s) p.i++;
      // Recover at the next declaration that starts in column 1.
      while (p.t.k !== 'eof' && !(p.t.nl && DECL.has(p.t.v) && (p.t.pos === 0 || src[p.t.pos - 1] === '\n')))
        p.i++;
      p.sig = [1];
    }
  }
  return { decls, errors, lost };
}

class Parser {
  constructor(src, file, toks) {
    this.src = src;
    this.file = file;
    this.toks = toks;
    this.i = 0;
    this.sig = [1];
  }
  get t() {
    return this.toks[this.i];
  }
  get prev() {
    return this.toks[this.i - 1];
  }
  peek(n = 1) {
    return this.toks[Math.min(this.i + n, this.toks.length - 1)];
  }
  is(v) {
    const t = this.t;
    return (t.k === 'op' || t.k === 'kw') && t.v === v;
  }
  nlSig() {
    return this.t.nl && this.sig[this.sig.length - 1];
  }
  acc(v) {
    if (this.is(v)) {
      this.i++;
      return this.prev;
    }
    return null;
  }
  show(t) {
    return t.k === 'eof'
      ? 'the end of the file'
      : t.k === 'str'
        ? 'text'
        : '`' + this.src.slice(t.pos, t.end) + '`';
  }
  err(msg, tok = this.t, extra) {
    throw new Diag('E010', msg, tok, extra);
  }
  want(v, where, hint) {
    if (this.is(v)) {
      this.i++;
      return this.prev;
    }
    // Point at the gap right after the previous token when a line simply ends too early.
    const tok =
      this.t.nl && this.i > 0 ? { file: this.file, pos: this.prev.end, end: this.prev.end + 1 } : this.t;
    this.err(
      `expected \`${v}\` ${where || ''}, found ${this.t.nl ? 'a new line' : this.show(this.t)}`.replace(
        ' ,',
        ',',
      ),
      tok,
      hint ? { hint } : undefined,
    );
  }
  id(what) {
    if (this.t.k === 'id') {
      this.i++;
      return this.prev;
    }
    if (this.t.k === 'kw')
      this.err(`\`${this.t.v}\` is a word Curtain uses itself, so it can't be ${what}`, this.t, {
        hint: `pick another name, such as \`${this.t.v}_\``,
      });
    this.err(`expected ${what}, found ${this.show(this.t)}`);
  }
  open(v, where, hint) {
    const t = this.want(v, where, hint);
    this.sig.push(v === '{' ? 1 : 0);
    return t;
  }
  close(v, opener) {
    this.sig.pop();
    if (this.is(v)) {
      this.i++;
      return this.prev;
    }
    const { file, pos } = opener;
    const line = this.src.slice(0, pos).split('\n').length;
    this.err(
      `expected \`${v}\` to close the \`${this.src[pos]}\` from line ${line}, found ${this.show(this.t)}`,
      this.t,
      {},
    );
  }
  endStmt() {
    if (this.t.nl || this.is('}') || this.t.k === 'eof' || this.acc(';')) return;
    this.err(`unexpected ${this.show(this.t)} after the end of this statement`, this.t, {
      hint: 'put each statement on its own line',
    });
  }

  // ---- declarations ----
  decl() {
    const t = this.t;
    const nx = this.peek();
    // `film`, `test` and `op` are only special here, so they stay free as ordinary names.
    const soft =
      t.k === 'id' &&
      ((t.v === 'film' && (nx.k === 'str' || nx.v === '{')) ||
        (t.v === 'test' && nx.k === 'str') ||
        (t.v === 'op' && nx.k === 'op'));
    if (t.k === 'kw' || soft)
      switch (t.v) {
        case 'use': {
          this.i++;
          if (this.t.k === 'str') {
            this.i++;
            return { k: 'use', tok: t, path: this.prev.v[0].s, at: this.prev };
          }
          const n = this.id('a module name');
          return { k: 'use', tok: t, path: n.v, at: n };
        }
        case 'const':
        case 'var': {
          this.i++;
          const n = this.id('a name');
          const type = this.acc(':') ? this.type() : null;
          this.want('=', `after \`${n.v}\``);
          const e = this.expr();
          this.endStmt();
          return {
            k: t.v === 'var' ? 'gvar' : 'const',
            tok: t,
            name: n.v,
            at: n,
            type,
            e,
            doc: t.doc,
            end: this.prev.end,
          };
        }
        case 'fn':
          return this.fn();
        case 'op': {
          this.i++;
          const o = this.t;
          if (!(o.v in BIN) && o.v !== '-') this.err(`${this.show(o)} can't be overloaded`);
          this.i++;
          const d = this.fnRest(t, 'op' + o.v, o);
          return d;
        }
        case 'struct':
          return this.struct();
        case 'enum':
          return this.enum();
        case 'test': {
          this.i++;
          const n = this.t;
          if (n.k !== 'str')
            this.err('expected a test name in quotes', n, {
              hint: 'test "adds numbers" { assert 1 + 1 == 2 }',
            });
          this.i++;
          const body = this.block();
          return { k: 'test', tok: t, name: n.v[0].s, at: n, body, end: this.prev.end };
        }
        case 'film': {
          this.i++;
          const args = [];
          const n = this.t;
          if (n.k === 'str') {
            this.i++;
            args.push({ name: 'title', e: { k: 'str', parts: n.v, tok: n } });
          }
          const o = this.open(
            '{',
            'after `film "name"`',
            'film "My film" { size: 1280x720, fps: 30, length: 8s }',
          );
          while (!this.is('}') && this.t.k !== 'eof') {
            const a = this.id('a setting name');
            this.want(':', `after \`${a.v}\``);
            args.push({ name: a.v, at: a, e: this.expr() });
            this.sep('}');
          }
          this.close('}', o);
          return {
            k: 'const',
            tok: t,
            name: 'FILM',
            at: t,
            type: null,
            film: true,
            end: this.prev.end,
            e: { k: 'call', f: { k: 'name', name: 'Film', tok: t }, args, tok: t },
          };
        }
      }
    if (t.k === 'id') {
      const c = closest(t.v, [...DECL]);
      const py = { def: 'fn', function: 'fn', func: 'fn', class: 'struct', import: 'use', type: 'struct' }[
        t.v
      ];
      if (py || (c && this.peek().k === 'id'))
        this.err(`\`${t.v}\` doesn't start anything here`, t, {
          hint: `did you mean \`${py || c}\`?`,
          fix: { file: this.file, pos: t.pos, end: t.end, text: py || c },
        });
    }
    this.err(`expected a declaration here, found ${this.show(t)}`, t, {
      hint: 'code that runs goes inside `fn main() { ... }`',
    });
  }
  sep(close) {
    if (this.acc(',')) return;
    if (this.is(close) || this.t.nl) return;
    this.err(`expected \`,\` or \`${close}\`, found ${this.show(this.t)}`);
  }
  tparams() {
    const r = [];
    if (!this.acc('<')) return r;
    do r.push(this.id('a type name').v);
    while (this.acc(','));
    this.want('>', 'after the type names');
    return r;
  }
  fn() {
    const t = this.t;
    this.i++;
    const n = this.id('a function name');
    return this.fnRest(t, n.v, n);
  }
  fnRest(t, name, at) {
    const tps = this.tparams();
    const o = this.open('(', `after \`${name}\``);
    const params = [];
    while (!this.is(')')) {
      const mut = !!this.acc('mut');
      const n = this.id('a parameter name');
      if (!this.is(':'))
        this.err(`parameter \`${n.v}\` needs a type`, n, { hint: `write \`${n.v}: f32\` (or another type)` });
      this.i++;
      const type = this.type();
      const def = this.acc('=') ? this.expr() : null;
      params.push({ name: n.v, at: n, mut, type, def });
      if (!this.acc(',')) break;
    }
    this.close(')', o);
    const ret = this.acc('->') ? this.type() : null;
    const sigEnd = this.prev.end;
    let body;
    if (this.acc('=')) {
      const e = this.expr();
      body = { k: 'block', stmts: [{ k: 'expr', e, tok: e.tok, arrow: true }], tok: e.tok };
      this.endStmt();
    } else body = this.block(`to start the body of \`${name}\``);
    return {
      k: 'fn',
      tok: t,
      name,
      at,
      tps,
      params,
      ret,
      body,
      doc: t.doc,
      arrow: body.stmts[0]?.arrow,
      sigEnd,
      end: this.prev.end,
    };
  }
  struct() {
    const t = this.t;
    this.i++;
    const n = this.id('a struct name');
    const tps = this.tparams();
    const o = this.open('{', `after \`struct ${n.v}\``);
    const fields = [];
    while (!this.is('}') && this.t.k !== 'eof') {
      const f = this.id('a field name');
      this.want(':', `after field \`${f.v}\``, `write \`${f.v}: f32\``);
      const type = this.type();
      const def = this.acc('=') ? this.expr() : null;
      fields.push({ name: f.v, at: f, type, def });
      this.sep('}');
    }
    this.close('}', o);
    return { k: 'struct', tok: t, name: n.v, at: n, tps, fields, doc: t.doc, end: this.prev.end };
  }
  enum() {
    const t = this.t;
    this.i++;
    const n = this.id('an enum name');
    const tps = this.tparams();
    const o = this.open('{', `after \`enum ${n.v}\``);
    const vs = [];
    while (!this.is('}') && this.t.k !== 'eof') {
      const v = this.id('a variant name');
      const types = [];
      if (this.is('(')) {
        const q = this.open('(');
        while (!this.is(')')) {
          if (this.t.k === 'id' && this.peek().v === ':') this.i += 2;
          types.push(this.type());
          if (!this.acc(',')) break;
        }
        this.close(')', q);
      }
      vs.push({ name: v.v, at: v, types });
      this.sep('}');
    }
    this.close('}', o);
    return { k: 'enum', tok: t, name: n.v, at: n, tps, variants: vs, doc: t.doc, end: this.prev.end };
  }

  // ---- types ----
  type() {
    const t = this.t;
    let r;
    if (this.is('[')) {
      const o = this.open('[');
      const el = this.type();
      this.close(']', o);
      r = { k: 'arr', el, tok: t };
    } else if (this.is('(')) {
      const o = this.open('(');
      const ts = [this.type()];
      while (this.acc(',')) ts.push(this.type());
      this.close(')', o);
      r = ts.length === 1 ? ts[0] : this.tuple(ts, t);
    } else if (this.is('fn')) {
      this.i++;
      const o = this.open('(');
      const ps = [];
      while (!this.is(')')) {
        const mut = !!this.acc('mut');
        const p = this.type();
        ps.push(mut ? { ...p, mut } : p);
        if (!this.acc(',')) break;
      }
      this.close(')', o);
      r = { k: 'fnt', ps, ret: this.acc('->') ? this.type() : null, tok: t };
    } else {
      const n = this.id('a type');
      const args = [];
      if (this.is('<')) {
        this.i++;
        do args.push(this.type());
        while (this.acc(','));
        if (this.is('>>')) {
          const x = this.t;
          this.toks.splice(
            this.i,
            1,
            { ...x, v: '>', end: x.pos + 1 },
            { ...x, v: '>', pos: x.pos + 1, nl: false },
          );
        }
        this.want('>', 'after the type');
      }
      r = { k: 'tn', name: n.v, args, tok: n };
    }
    while (!this.t.nl && (this.is('?') || this.is('??'))) {
      if (this.acc('??')) r = { k: 'tn', name: 'Option', args: [r], tok: t };
      else this.i++;
      r = { k: 'tn', name: 'Option', args: [r], tok: t };
    }
    return r;
  }

  tuple(args, tok) {
    if (args.length > 4)
      this.err(`this groups ${args.length} values, but the most is 4`, tok, {
        hint: 'make a `struct` with named fields; it is easier to read too',
      });
    return { k: 'tn', name: 'Tuple' + args.length, args, tok };
  }
  // `a` or `(a, b)` after let, var and for
  names(what) {
    if (!this.is('(')) return { one: this.id(what) };
    const o = this.open('(');
    const many = [this.id(what)];
    while (this.acc(',')) many.push(this.id(what));
    this.close(')', o);
    return { many, at: { file: this.file, pos: o.pos, end: this.prev.end } };
  }

  // ---- statements ----
  block(where) {
    const o = this.open('{', where);
    const stmts = [];
    while (!this.is('}') && this.t.k !== 'eof') {
      const s = this.i,
        sig = this.sig.slice();
      try {
        stmts.push(this.stmt());
      } catch (e) {
        if (!(e instanceof Diag) || !this.fail) throw e;
        // Skip just this statement, so the rest of the function is still checked.
        let d = 0,
          j = s;
        const end = Math.max(this.i, s + 1);
        for (; this.toks[j].k !== 'eof'; j++) {
          const t = this.toks[j];
          if (j >= end && d === 0 && (t.nl || t.v === '}')) break;
          if (t.k === 'op') {
            if ('{(['.includes(t.v)) d++;
            else if ('})]'.includes(t.v) && --d < 0) throw e;
          }
          if (t.nl && DECL.has(t.v) && this.src[t.pos - 1] === '\n') throw e;
        }
        if (this.toks[j].k === 'eof') throw e;
        this.fail(e);
        this.i = j;
        this.sig = sig;
        const a = this.toks[s],
          b = this.toks[s + 1];
        stmts.push({ k: 'bad', name: b?.k === 'id' ? b.v : null, tok: a });
      }
    }
    const c = this.close('}', o);
    return { k: 'block', stmts, tok: o, endTok: c };
  }
  stmt() {
    const t = this.t;
    if (t.k === 'kw')
      switch (t.v) {
        case 'let':
        case 'var': {
          this.i++;
          if (this.is('mut'))
            this.err('Curtain uses `var` for things that change', this.t, {
              hint: 'write `var x = ...` instead of `let mut x = ...`',
            });
          const { one: n, many, at } = this.names('a name');
          if (many) {
            this.want('=', 'after the names');
            const e = this.expr();
            this.endStmt();
            return { k: 'lets', mut: t.v === 'var', names: many, at, e, tok: t };
          }
          const type = this.acc(':') ? this.type() : null;
          this.want('=', `after \`${n.v}\``, `every variable starts with a value: \`${t.v} ${n.v} = 0\``);
          const e = this.expr();
          this.endStmt();
          return { k: 'let', mut: t.v === 'var', name: n.v, at: n, type, e, tok: t };
        }
        case 'while': {
          this.i++;
          const c = this.expr();
          const body = this.block('to start the loop body');
          return { k: 'while', c, body, tok: t };
        }
        case 'for': {
          this.i++;
          const a = this.names('a loop variable');
          const b = !a.many && this.acc(',') ? this.names('a loop variable') : null;
          const last = b || a;
          this.want('in', 'after the loop variable', 'write `for i in 0..10 { ... }`');
          const e = this.expr();
          let hi = null,
            by = null,
            incl = false;
          if (this.is('..') || this.is('..=')) {
            incl = this.t.v === '..=';
            this.i++;
            hi = this.expr();
            if (this.t.k === 'id' && this.t.v === 'step') {
              this.i++;
              by = this.expr();
            }
          }
          const body = this.block('to start the loop body');
          return {
            k: 'for',
            idx: b ? a.one : null,
            v: last.one || last.at,
            many: last.many,
            e,
            hi,
            by,
            incl,
            body,
            tok: t,
          };
        }
        case 'return': {
          this.i++;
          const e = this.t.nl || this.is('}') || this.is(';') ? null : this.expr();
          this.endStmt();
          return { k: 'ret', e, tok: t };
        }
        case 'break':
        case 'continue':
          this.i++;
          this.endStmt();
          return { k: t.v, tok: t };
        case 'assert': {
          this.i++;
          const e = this.expr();
          const msg = this.acc(',') ? this.expr() : null;
          this.endStmt();
          return { k: 'assert', e, msg, tok: { file: this.file, pos: t.pos, end: this.prev.end } };
        }
        case 'fn':
          this.err("functions can't be declared inside functions", t, {
            hint: 'move it out to the top level, or use a lambda: `|x| x * 2`',
          });
        case 'const':
          this.err('`const` goes at the top level', t, { hint: 'inside a function use `let`' });
      }
    if (this.is('{')) {
      const b = this.block();
      return { k: 'blk', body: b, tok: t };
    }
    if (t.k === 'id' && ['id', 'int', 'float', 'str'].includes(this.peek().k) && !this.peek().nl) {
      const c =
        { int: 'let', auto: 'var', elif: 'else if', mut: 'var', elsif: 'else if' }[t.v] ||
        closest(t.v, [...KEYWORDS]);
      this.err(
        `\`${this.src.slice(t.pos, this.peek().end)}\` isn't something Curtain understands`,
        t,
        c
          ? { hint: `did you mean \`${c}\`?`, fix: { file: this.file, pos: t.pos, end: t.end, text: c } }
          : {},
      );
    }
    const e = this.expr();
    if (this.t.k === 'op' && ASSIGN.has(this.t.v)) {
      const o = this.t;
      this.i++;
      const r = this.expr();
      this.endStmt();
      return { k: 'assign', o: o.v, l: e, r, tok: t, opTok: o };
    }
    if (this.is('+') && this.peek().v === '+')
      this.err('Curtain has no `++`', this.t, { hint: 'write `+= 1`' });
    this.endStmt();
    return { k: 'expr', e, tok: { file: this.file, pos: t.pos, end: this.prev.end } };
  }

  // ---- expressions ----
  expr(min = 1) {
    let l = this.unary();
    for (;;) {
      const t = this.t;
      const pr = t.k === 'op' ? BIN[t.v] : 0;
      if (!pr || pr < min) break;
      if (this.nlSig() && t.v === '-') break; // a line that starts with `-` is a new statement
      this.i++;
      const r = this.expr(pr + 1);
      l = {
        k: 'bin',
        o: t.v,
        a: l,
        b: r,
        tok: { file: this.file, pos: l.tok.pos, end: r.tok.end },
        opTok: t,
      };
      if (pr === 4 && this.t.k === 'op' && BIN[this.t.v] === 4)
        this.err("comparisons can't be chained", this.t, { hint: 'write `a < b && b < c`' });
    }
    return l;
  }
  unary() {
    const t = this.t;
    if (this.is('-') || this.is('!')) {
      this.i++;
      const e = this.unary();
      return { k: 'un', o: t.v, e, tok: { file: this.file, pos: t.pos, end: e.tok.end } };
    }
    return this.postfix(this.primary());
  }
  postfix(e) {
    for (;;) {
      const t = this.t;
      const span = () => ({ file: this.file, pos: e.tok.pos, end: this.prev.end });
      if (t.k === 'float' && !t.nl && this.src[t.pos] === '.' && t.pos === this.prev.end) {
        this.i++;
        e = { k: 'field', e, name: this.src.slice(t.pos + 1, t.end), at: t, tok: span() };
      } else if (this.is('.')) {
        this.i++;
        if (this.t.k === 'int' && this.t.pos === this.prev.end) {
          const n = this.t;
          this.i++;
          e = { k: 'field', e, name: String(n.v), at: n, tok: span() };
          continue;
        }
        const n = this.t.k === 'kw' ? (this.i++, this.prev) : this.id('a field or function name');
        if (this.is('(') && !this.t.nl) {
          const args = this.args();
          e = { k: 'call', f: { k: 'name', name: n.v, tok: n }, self: e, args, tok: span() };
        } else e = { k: 'field', e, name: n.v, at: n, tok: span() };
      } else if (this.is('(') && !this.nlSig()) {
        const args = this.args();
        e = { k: 'call', f: e, args, tok: span() };
      } else if (this.is('[') && !this.nlSig()) {
        const o = this.open('[');
        if (this.is('..') || this.is('..=')) {
          this.i++;
          const hi = this.is(']') ? null : this.expr();
          this.close(']', o);
          e = { k: 'slice', e, lo: null, hi, tok: span() };
          continue;
        }
        const i = this.expr();
        if (this.is('..') || this.is('..=')) {
          const inc = this.t.v === '..=';
          this.i++;
          const hi = this.is(']') ? null : this.expr();
          this.close(']', o);
          e = { k: 'slice', e, lo: i, hi, inc, tok: span() };
        } else {
          this.close(']', o);
          e = { k: 'index', e, i, tok: span() };
        }
      } else if (this.is('?') && !this.t.nl) {
        this.i++;
        e = { k: 'try', e, tok: span() };
      } else return e;
    }
  }
  args() {
    const o = this.open('(');
    const args = [];
    while (!this.is(')') && this.t.k !== 'eof') {
      if (this.t.k === 'id' && this.peek().k === 'op' && this.peek().v === ':') {
        const n = this.t;
        this.i += 2;
        const mut = !!this.acc('mut');
        args.push({ name: n.v, at: n, mut, e: this.expr() });
      } else {
        const mut = !!this.acc('mut');
        args.push({ mut, e: this.expr() });
      }
      if (!this.acc(',')) break;
    }
    this.close(')', o);
    return args;
  }
  primary() {
    const t = this.t;
    switch (t.k) {
      case 'int':
        this.i++;
        return { k: 'int', v: t.v, byte: t.byte, tok: t };
      case 'float':
        this.i++;
        return { k: 'float', v: t.v, tok: t };
      case 'size':
        this.i++;
        return {
          k: 'call',
          f: { k: 'name', name: 'Size', tok: t },
          args: t.v.map((v) => ({ e: { k: 'int', v: BigInt(v), tok: t } })),
          tok: t,
        };
      case 'str': {
        this.i++;
        const parts = t.v.map((q) => {
          if ('s' in q) return q;
          const sub = new Parser(this.src, this.file, lex(this.src, this.file, q.pos, q.end));
          sub.sig = [0];
          const e = sub.expr();
          if (sub.t.k !== 'eof') sub.err(`unexpected ${sub.show(sub.t)} inside \`{ }\``);
          return { e, fmt: q.fmt };
        });
        return { k: 'str', parts, tok: t };
      }
      case 'id':
        this.i++;
        return { k: 'name', name: t.v, tok: t };
      case 'kw':
        if (t.v === 'true' || t.v === 'false') {
          this.i++;
          return { k: 'bool', v: t.v === 'true', tok: t };
        }
        if (t.v === 'if') return this.ifx();
        if (t.v === 'match') return this.match();
        this.err(`\`${t.v}\` can't be used as a value`, t);
      case 'op':
        if (t.v === '(') {
          const o = this.open('(');
          const e = this.expr();
          if (this.is(',')) {
            const args = [{ e }];
            while (this.acc(',') && !this.is(')')) args.push({ e: this.expr() });
            this.close(')', o);
            const tok = { file: this.file, pos: t.pos, end: this.prev.end };
            this.tuple(args, tok);
            return { k: 'call', f: { k: 'name', name: 'Tuple' + args.length, tok }, args, tok };
          }
          this.close(')', o);
          return { ...e, tok: { file: this.file, pos: t.pos, end: this.prev.end }, paren: true };
        }
        if (t.v === '[') {
          const o = this.open('[');
          const els = [];
          while (!this.is(']') && this.t.k !== 'eof') {
            els.push(this.expr());
            if (!this.acc(',')) break;
          }
          this.close(']', o);
          return { k: 'array', els, tok: { file: this.file, pos: t.pos, end: this.prev.end } };
        }
        if (t.v === '|' || t.v === '||') {
          const ps = [];
          this.i++;
          if (t.v === '|') {
            while (!this.is('|')) {
              const mut = !!this.acc('mut');
              const n = this.id('a parameter name');
              ps.push({ name: n.v, at: n, mut, type: this.acc(':') ? this.type() : null });
              if (!this.acc(',')) break;
            }
            this.want('|', 'after the lambda parameters');
          }
          let body;
          if (this.is('{')) body = this.block();
          else {
            const e = this.expr();
            const s = { k: 'expr', e, tok: e.tok };
            if (this.t.k === 'op' && ASSIGN.has(this.t.v)) {
              const o = this.t;
              this.i++;
              const r = this.expr();
              body = {
                k: 'block',
                tok: e.tok,
                stmts: [{ k: 'assign', o: o.v, l: e, r, tok: e.tok, opTok: o }],
              };
            } else body = { k: 'block', stmts: [s], tok: e.tok };
          }
          return { k: 'lambda', ps, body, tok: { file: this.file, pos: t.pos, end: this.prev.end } };
        }
        if (t.v === '{') return { k: 'blockx', body: this.block(), tok: t };
    }
    this.err(`expected a value, found ${this.show(t)}`, t);
  }
  ifx() {
    const t = this.t;
    this.i++;
    const c = this.expr();
    const a = this.block('to start the `if` body');
    let b = null;
    if (this.is('=')) this.err('`=` assigns; use `==` to compare');
    if (this.acc('else')) {
      if (this.is('if')) {
        const n = this.ifx();
        b = { k: 'block', stmts: [{ k: 'expr', e: n, tok: n.tok }], tok: n.tok };
      } else b = this.block('after `else`');
    }
    return { k: 'if', c, a, b, tok: { file: this.file, pos: t.pos, end: t.end } };
  }
  match() {
    const t = this.t;
    this.i++;
    const e = this.expr();
    const o = this.open('{', 'after the value to match');
    const arms = [];
    while (!this.is('}') && this.t.k !== 'eof') {
      const pats = [this.pat()];
      while (this.acc('|')) pats.push(this.pat());
      const guard = this.acc('if') ? this.expr() : null;
      this.want('=>', 'after the pattern');
      let body;
      if (this.is('{')) body = this.block();
      else {
        const s = this.t;
        if (s.k === 'kw' && ['return', 'break', 'continue'].includes(s.v)) {
          this.i++;
          const v = s.v === 'return' && !this.t.nl && !this.is(',') && !this.is('}') ? this.expr() : null;
          body = {
            k: 'block',
            tok: s,
            stmts: [s.v === 'return' ? { k: 'ret', e: v, tok: s } : { k: s.v, tok: s }],
          };
        } else {
          const x = this.expr();
          if (this.t.k === 'op' && ASSIGN.has(this.t.v)) {
            const q = this.t;
            this.i++;
            const r = this.expr();
            body = {
              k: 'block',
              tok: x.tok,
              stmts: [{ k: 'assign', o: q.v, l: x, r, tok: x.tok, opTok: q }],
            };
          } else body = { k: 'block', stmts: [{ k: 'expr', e: x, tok: x.tok }], tok: x.tok };
        }
      }
      arms.push({ pats, guard, body, tok: pats[0].tok });
      this.sep('}');
    }
    this.close('}', o);
    return { k: 'match', e, arms, tok: t };
  }
  pat() {
    const t = this.t;
    if (t.k === 'id') {
      this.i++;
      if (t.v === '_') return { k: 'any', tok: t };
      let n = t;
      if (this.is('.')) {
        this.i++;
        n = this.id('a variant name');
      }
      const binds = [];
      let has = false;
      if (this.is('(')) {
        has = true;
        const o = this.open('(');
        while (!this.is(')')) {
          binds.push(this.id('a name for the value'));
          if (!this.acc(',')) break;
        }
        this.close(')', o);
      }
      return { k: 'variant', name: n.v, en: n === t ? null : t.v, binds, has, tok: n };
    }
    const e = this.unary();
    return { k: 'lit', e, tok: e.tok };
  }
}
