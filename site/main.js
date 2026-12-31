import { check, describe, loadWasm, emitWasm, graph, impact, label, format } from '../src/index.js';
import { compileWeb, kindOf, webPage } from '../src/web.js';
import { lex, KEYWORDS } from '../src/lexer.js';
import { PRIMS } from '../src/types.js';
import { filmView, FilmPlayer, dragLook, FILM_CSS } from '../web/player.js';
import { appView, APP_CSS } from '../web/app.js';
import { assetLoader } from '../src/assets/host.js';
import { loadShaper, shaperReady } from '../src/assets/letters.js';

// The page reads the language straight from its source folders; there is nothing to build.
const root = new URL('../', import.meta.url);
const packed = globalThis.CURTAIN_FILES;
const text = async (p) => packed?.[p] ?? (await fetch(new URL(p, root))).text();
const bytes = async (p) => new Uint8Array(await (await fetch(new URL(p, root))).arrayBuffer());
const many = async (dir, names) =>
  Object.fromEntries(await Promise.all(names.map(async (n) => [n, await text(`${dir}/${n}.ctn`)])));
const LIST = [
  ['premiere', 'Premiere', '3D film'],
  ['namaste', 'नमस्ते', '3D film'],
  ['jewels', 'Jewels', '3D film'],
  ['donut', 'Donut', '3D film'],
  ['opening_night', 'Opening Night', '3D film with sound'],
  ['expenses', 'Expenses', 'App', 'ui.input("What?")\nui.bars(...)'],
  ['counter', 'Counter', 'App', 'if ui.button("+") {\n  s.count += 1 }'],
  ['tour', 'Quick tour', 'Program', 'match shape {\n  Dot => 0'],
  ['spiral', 'Neural network', 'AI', 'grad(|m| loss(m))'],
  ['hello', 'Hello', 'Program', 'print("Hello")'],
];
const [STD, EXAMPLES, GUIDE, BENCH] = await Promise.all([
  many('std', ['prelude', 'film', 'render', 'ai', 'app', 'json', 'time']),
  many(
    'examples',
    LIST.map((x) => x[0]),
  ),
  text('docs/AI-GUIDE.md'),
  text('bench/results.json').then(JSON.parse),
]);
// 3D text needs a font and the text shaper; fetch them the first time a program uses `letters`.
const VENDOR = {};
let shaping = null;
const wantsText = (s) => /\bletters\s*\(/.test(s) && !shaperReady();
const getShaper = () =>
  (shaping ||= Promise.all(
    ['harfbuzz/harfbuzz.wasm', 'fonts/Poppins-Bold.ttf'].map((p) => bytes('vendor/' + p)),
  ).then(async ([w, f]) => {
    VENDOR['fonts/Poppins-Bold.ttf'] = f;
    await loadShaper(w);
  }));

const $ = (id) => document.getElementById(id);
const src = $('src'),
  hl = $('hl'),
  gut = $('gut'),
  info = $('info'),
  stage = $('stage'),
  under = $('under'),
  state = $('state');
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const css = document.createElement('style');
css.textContent = FILM_CSS + APP_CSS;
document.head.append(css);
const load = (p) => (STD[p] ? { file: `std/${p}.ctn`, src: STD[p], std: true } : null);
const FILE = 'main.ctn';
load.asset = assetLoader({ file: () => null, vendor: (p) => VENDOR[p] });
let pick = LIST[0][0];
const choose = (k) => {
  pick = k;
  for (const b of $('acts').children) b.setAttribute('aria-pressed', b.dataset.k === k);
  ideas();
};
for (const [k, n, kind, code] of LIST) {
  const b = document.createElement('button');
  b.className = 'act';
  b.dataset.k = k;
  const i = document.createElement('i');
  if (code) i.textContent = code;
  else i.style.backgroundImage = `url(${new URL(`img/${k}-s.webp`, import.meta.url)})`;
  const t = document.createElement('small');
  t.textContent = kind;
  b.append(i, n, t);
  b.onclick = () => open_(k);
  $('acts').append(b);
}
// One-click changes, so people can see what happens before they know the language.
const IDEAS = {
  premiere: [
    ['Blue curtain', 'velvet(vec3(0.42, 0.010, 0.030))', 'velvet(vec3(0.015, 0.05, 0.42))'],
    ['Letters of glass', '.of(gold(0.2))', '.of(glass(vec3(0.6, 0.9, 1.0)))'],
    ['Write नमस्ते', 'letters("Curtain")', 'letters("नमस्ते")'],
    ['Make a mistake', 'velvet(vec3', 'velvt(vec3'],
  ],
  namaste: [
    ['Silver letters', '.of(gold(0.12))', '.of(silver(0.05))'],
    ['Your own word', 'letters("नमस्ते")', 'letters("Hello")'],
    ['Make a mistake', 'text3d(p', 'text3(p'],
  ],
  jewels: [
    ['Ring of glass', 'knot.of(gold(0.14))', 'knot.of(diamond())'],
    ['White marble', 'vec3(0.035, 0.035, 0.042), vec3(0.75, 0.52, 0.24)', 'vec3(0.8), vec3(0.2)'],
    ['Make a mistake', 'copper(0.3)', 'coper(0.3)'],
  ],
  donut: [
    ['Chocolate', 'rgb(0xff5fa2)', 'rgb(0x4a2210)'],
    ['Make a mistake', 'rough: 0.25', 'ruff: 0.25'],
  ],
  counter: [['Make a mistake', 's.count', 's.cuont']],
  hello: [
    ['Count to ten', '1..=3', '1..=10'],
    ['Make a mistake', 'print("{i}', 'pint("{i}'],
  ],
};
function ideas() {
  const box = $('ideas');
  box.replaceChildren();
  for (const [name, a, b] of IDEAS[pick] || []) {
    if (!src.value.includes(a)) continue;
    const x = document.createElement('button');
    x.textContent = name;
    x.onclick = () => {
      const at = src.value.indexOf(a);
      src.focus({ preventScroll: true });
      src.setSelectionRange(at, at + a.length);
      insert(b);
      clearTimeout(timer);
      const r = live();
      jump(src.value.slice(0, at).split('\n').length);
      if (r && !r.errors && view?.kind !== 'film') run();
      ideas();
    };
    box.append(x);
  }
  if (box.childNodes.length) box.prepend('One click:');
}
let last = null,
  view = null,
  worker = null,
  timer = 0,
  sched = 0,
  shown = '';

// ---- editor ----
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function paint(errs = []) {
  const s = src.value;
  let toks = [];
  try {
    toks = lex(s, FILE);
  } catch {
    /* half-typed text: show it plain */
  }
  const out = [];
  let at = 0;
  const marks = errs.map((e) => [e.pos, e.pos + e.length]);
  const put = (a, b, cls) => {
    if (a >= b) return;
    const m = marks.find(([x, y]) => x < b && y > a);
    const h = esc(s.slice(a, b));
    out.push(cls || m ? `<span class="${cls || ''}${m ? ' err' : ''}">${h}</span>` : h);
  };
  const gap = (a, b) => {
    const g = s.slice(a, b);
    let k = 0;
    for (const m of g.matchAll(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g)) {
      put(a + k, a + m.index);
      out.push(`<span class="t-com">${esc(m[0])}</span>`);
      k = m.index + m[0].length;
    }
    put(a + k, b);
  };
  toks.forEach((t, i) => {
    if (t.k === 'eof') return;
    gap(at, t.pos);
    const n = toks[i + 1];
    const c =
      t.k === 'str'
        ? 't-str'
        : t.k === 'int' || t.k === 'float' || t.k === 'size'
          ? 't-num'
          : t.k === 'kw' || (['film', 'test', 'op'].includes(t.v) && t.nl && n?.k !== 'op')
            ? 't-kw'
            : t.k === 'id'
              ? PRIMS.includes(t.v) || /^[A-Z][a-z]/.test(t.v)
                ? 't-ty'
                : n?.v === '('
                  ? 't-fn'
                  : ''
              : '';
    put(t.pos, t.end, c);
    at = t.end;
  });
  gap(at, s.length);
  hl.innerHTML = out.join('') + '\n';
  const bad = new Set(errs.map((e) => e.line));
  gut.innerHTML = s
    .split('\n')
    .map((_, i) => (bad.has(i + 1) ? `<b>${i + 1}</b>` : i + 1))
    .join('\n');
}
const insert = (t) => {
  if (!document.execCommand('insertText', false, t)) {
    src.setRangeText(t, src.selectionStart, src.selectionEnd, 'end');
    src.dispatchEvent(new Event('input'));
  }
};
src.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    run(true);
    return;
  }
  if (e.key === 'Tab' && !e.shiftKey && src.selectionStart === src.selectionEnd && !tabOut) {
    e.preventDefault();
    insert('  ');
  }
  tabOut = e.key === 'Escape';
  if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    const l = src.value.slice(0, src.selectionStart).split('\n').pop();
    const pad = /^ */.exec(l)[0] + (/[{([]\s*$/.test(l) ? '  ' : '');
    insert('\n' + pad);
  }
});
let tabOut = false;
src.addEventListener('input', () => {
  paint();
  keep();
  clearTimeout(timer);
  timer = setTimeout(live, view?.kind === 'film' ? 650 : 280);
});
document.addEventListener('selectionchange', () => {
  if (document.activeElement === src && last?.ck && !last.errors) {
    clearTimeout(sched);
    sched = setTimeout(who, 120);
  }
});
const keep = () => {
  try {
    localStorage.setItem('curtain-code', src.value);
    localStorage.setItem('curtain-pick', pick);
  } catch {
    /* private window */
  }
};
const posOf = (e) => {
  const ls = src.value.split('\n');
  let p = 0;
  for (let i = 0; i < e.line - 1; i++) p += ls[i].length + 1;
  return p + e.col - 1;
};
const jump = (line, col = 1) => {
  const p = posOf({ line, col });
  src.focus();
  src.setSelectionRange(p, p);
  $('ed').scrollTop = Math.max(0, line * parseFloat(getComputedStyle($('ed')).lineHeight) - 120);
};

// ---- checking while you type ----
const mk = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
function live() {
  if (wantsText(src.value)) {
    state.textContent = 'Fetching the letters';
    getShaper().then(
      () => run(),
      () => (state.textContent = "The letters couldn't be loaded. Check your connection."),
    );
    return null;
  }
  const t0 = performance.now();
  let r;
  try {
    r = compileWeb(FILE, src.value, load);
  } catch (e) {
    state.textContent = 'compiler problem';
    info.replaceChildren(mk('div', '', `The compiler itself failed: ${e.message}`));
    console.error(e);
    return null;
  }
  r.ms = performance.now() - t0;
  last = r;
  const errs = (r.errors || []).filter((e) => e.file === FILE).map((e) => ({ ...e, pos: posOf(e) }));
  paint(errs);
  info.replaceChildren();
  $('test').hidden = !/^test "/m.test(src.value);
  if (r.errors) {
    state.textContent = `${r.errors.length} mistake${r.errors.length > 1 ? 's' : ''}`;
    for (const e of r.errors.slice(0, 8)) {
      const d = mk('div', 'e');
      const a = mk('button', 'lk', `Line ${e.line}: ${e.message}`);
      a.onclick = () => jump(e.line, e.col);
      d.append(a);
      if (e.hint) d.append(mk('span', '', e.hint));
      if (e.note) d.append(mk('span', '', e.note));
      if (e.fix && e.fix.file === FILE) {
        const b = mk('button', 'btn', 'Fix it');
        b.onclick = () => {
          src.focus();
          src.setSelectionRange(e.fix.pos, e.fix.end);
          insert(e.fix.text);
        };
        d.append(b);
      }
      info.append(d);
    }
    return r;
  }
  state.textContent = `Compiled in ${r.ms.toFixed(0)} ms`;
  for (const w of (r.warnings || []).slice(0, 3)) {
    const a = mk('button', 'lk', `Line ${w.line}: ${w.message}`);
    a.onclick = () => jump(w.line, w.col);
    info.append(a);
  }
  who();
  if (r.kind === 'film' && view?.kind === 'film') view.set(film(r));
  else if (r.kind === 'film' && view?.kind === 'picture' && src.value !== EXAMPLES[pick]) showFilm(r);
  return r;
}
// Which other parts depend on the thing under the cursor?
function who() {
  const ck = last?.ck;
  if (!ck || last.errors) return;
  info.querySelector('.who')?.remove();
  const p = src.selectionStart;
  const { own } = (last.graph ||= graph(ck));
  const d = own.find((x) => x.tok.pos <= p && p <= x.end);
  if (!d) return;
  const l = impact(ck, [d]);
  const box = mk('div', 'who');
  box.append(
    mk('span', '', l.length ? `Changing ${label(d)} affects: ` : `Nothing else depends on ${label(d)}.`),
  );
  l.slice(0, 12).forEach((x, i) => {
    if (i) box.append(', ');
    const b = mk('button', 'lk', x.what);
    b.style.display = 'inline';
    b.onclick = () => jump(x.places[0].line, x.places[0].col);
    box.append(b);
  });
  if (l.length > 12) box.append(` and ${l.length - 12} more`);
  info.append(box);
}

// ---- running ----
const pcm = (s) => {
  let b;
  const i = loadWasm(new WebAssembly.Module(s.bytes), s.locs, {
    print() {},
    bytes: (x) => {
      b = x;
    },
  });
  i.exports.init();
  i.exports.root0();
  return Float32Array.from(new Int16Array(b.buffer, 0, b.length >> 1), (x) => x / 32768);
};
const film = (r) => ({ info: r.info, shaders: r.shaders, sound: r.sound ? () => pcm(r.sound) : null });
const reset = () => {
  view?.close?.();
  view = null;
  worker?.terminate();
  worker = null;
  $('stop').hidden = true;
  stage.replaceChildren();
  under.textContent = '';
};
// Let the page show what it has before something long starts.
const painted = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
const PICTURES = new Set(['premiere', 'namaste', 'jewels', 'donut', 'opening_night']);
// Once somebody has played a film and it ran well, the next ones start by themselves.
let quick = false;
// An untouched example is a picture until somebody presses play, so that the page stays light.
function showPicture() {
  reset();
  last = null;
  const b = mk('button', 'picture');
  const i = document.createElement('img');
  i.src = new URL(`img/${pick}.webp`, import.meta.url).href;
  i.alt = '';
  i.width = 1280;
  i.height = 720;
  b.append(i, mk('span', '', 'Play in 3D'));
  b.onclick = () => run(true);
  stage.append(b);
  view = { kind: 'picture' };
  $('save').hidden = false;
  $('test').hidden = true;
  info.replaceChildren();
  paint();
  state.textContent = 'Ready to play';
  under.textContent = 'Press play, or change the code, and your graphics card draws this film live.';
}
function showFilm(r, play) {
  reset();
  view = {
    kind: 'film',
    ...filmView(stage, film(r), {
      play,
      autoplay: !calm,
      on: (s) => {
        if (s.loaded) quick = !view.player.weak;
        if (s.tooSlow)
          under.textContent =
            "This device's graphics chip can't keep up with this film, so it stopped at a still picture. Drag still turns it.";
        else if (s.live)
          under.textContent = 'Drag to look around. Press Film quality for real light and reflections.';
        else if (s.max)
          under.textContent =
            s.n < s.max
              ? `Film quality: ${s.n} of ${s.max} light paths per pixel`
              : 'Finished at film quality.';
      },
    }),
  };
}
function run(byHand, tests) {
  clearTimeout(timer);
  if (!byHand && !tests && !quick && PICTURES.has(pick) && src.value === EXAMPLES[pick]) return showPicture();
  const r = live();
  if (!r || r.errors) {
    if (byHand && !stage.childNodes.length) under.textContent = 'Fix the marked mistakes first.';
    return;
  }
  $('save').hidden = !!tests;
  if (r.kind === 'film' && !tests) {
    if (view?.kind === 'film') {
      if (byHand) view.player.play();
    } else showFilm(r, byHand);
    return;
  }
  reset();
  if (r.kind === 'app' && !tests) {
    let args = [],
      out = '';
    const dec = new TextDecoder();
    const i = loadWasm(new WebAssembly.Module(r.bytes), r.locs, {
      print: (s) => console.log(s),
      bytes: (b) => {
        out = dec.decode(b);
      },
      get args() {
        return args;
      },
    });
    i.exports.init();
    view = {
      kind: 'app',
      ...appView(
        stage,
        (a) => {
          args = a;
          out = '';
          i.exports.root0();
          return out;
        },
        {
          film: r.shaders && ((d) => filmView(d, film(r), { autoplay: true })),
          onError: (e) => {
            stage.replaceChildren(mk('pre', 'out', `panic: ${e.message}\n${e.at || ''}`));
          },
        },
      ),
    };
    under.textContent = 'This app runs here now. The same file runs on phones, Windows, Mac and Linux.';
    return;
  }
  const pre = mk('pre', 'out');
  stage.append(pre);
  let prog = r,
    names = null;
  if (tests) {
    const c = check(FILE, src.value, load, { tests: true });
    const w = emitWasm(c.prog);
    names = c.prog.tests.map((t) => t.decl.name);
    prog = { bytes: w.bytes, locs: w.locs, run: names.map((_, i) => `root${i}`) };
  } else prog = { ...r, run: ['root' + r.roots.indexOf('main')] };
  const one = (k) => {
    if (names && k >= names.length) {
      $('stop').hidden = true;
      worker?.terminate();
      worker = null;
      return;
    }
    const w = (worker = new Worker(new URL('runner.js', import.meta.url), { type: 'module' }));
    $('stop').hidden = false;
    const wait = setTimeout(() => {
      under.textContent = 'Still running.';
    }, 3000);
    w.onmessage = ({ data: m }) => {
      if (m.out) {
        pre.append(m.out);
        pre.scrollTop = pre.scrollHeight;
      }
      if ('done' in m || m.fail) {
        clearTimeout(wait);
        w.terminate();
        $('stop').hidden = true;
        if (m.fail) {
          const l = /:(\d+):(\d+)$/.exec(m.at || '');
          const b = mk(
            'button',
            'lk p',
            `${names ? `FAIL ${names[k]}\n` : ''}panic: ${m.fail}${l ? `\n  line ${l[1]}` : ''}${m.trace.map((x) => `\n  in ${x}`).join('')}\n`,
          );
          if (l) b.onclick = () => jump(+l[1], +l[2]);
          pre.append(b);
        } else if (names) pre.append(`pass ${names[k]}\n`);
        if (names) one(k + 1);
        else
          under.textContent = m.fail
            ? 'Stopped by a panic. Click it to go to the line.'
            : `Ran in ${m.done.toFixed(0)} ms.`;
      }
    };
    w.onerror = (e) => {
      clearTimeout(wait);
      pre.append(`Could not start: ${e.message || 'this browser blocked the worker'}`);
    };
    w.postMessage({ bytes: prog.bytes, locs: prog.locs, run: names ? [`root${k}`] : prog.run });
  };
  one(0);
}
$('run').onclick = () => run(true);
$('test').onclick = () => run(true, true);
$('stop').onclick = () => {
  worker?.terminate();
  worker = null;
  $('stop').hidden = true;
  under.textContent = 'Stopped.';
};
function open_(k) {
  src.value = EXAMPLES[k] ?? src.value;
  $('ed').scrollTop = 0;
  choose(k);
  keep();
  reset();
  run();
}
$('link').hidden = !!window.claude; // inside claude.ai the page has no address of its own
$('link').onclick = async () => {
  const same = src.value === EXAMPLES[pick];
  const u = new URL(location.href);
  u.search = '';
  u.hash = same ? `try=${pick}` : `code=${await zip(src.value)}`;
  await copy(u.href, $('link'));
};
const copy = async (t, b) => {
  const was = b.textContent;
  try {
    await navigator.clipboard.writeText(t);
    b.textContent = 'Copied';
  } catch {
    b.textContent = "Couldn't copy";
  }
  setTimeout(() => (b.textContent = was), 1600);
};
for (const b of document.querySelectorAll('[data-copy]'))
  b.onclick = () => copy($(b.dataset.copy).textContent, b);
const through = async (data, s) =>
  new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(s)).arrayBuffer());
const zip = async (t) =>
  btoa(String.fromCharCode(...(await through(t, new CompressionStream('deflate-raw')))))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
const unzip = async (t) =>
  new TextDecoder().decode(
    await through(
      Uint8Array.from(atob(t.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)),
      new DecompressionStream('deflate-raw'),
    ),
  );

// ---- extras that need the page's permissions ----
let downloads = null;
(async () => {
  downloads = await window.claude?.use?.('downloads');
})();
$('save').onclick = async () => {
  try {
    const files = Object.fromEntries(
      await Promise.all(
        ['../src/wasm_host.js', 'player.js', 'app.js'].map(async (p) => [
          p,
          await text(p.startsWith('../') ? p.slice(3) : 'web/' + p),
        ]),
      ),
    );
    const o = webPage(FILE, src.value, load, (p) => files[p]);
    const filename = `${(last?.info?.title || pick).toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'curtain'}.html`;
    const data = new Blob([o.html], { type: 'text/html' });
    if (downloads) await downloads.save({ filename, data });
    else {
      const a = mk('a');
      a.href = URL.createObjectURL(data);
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }
    state.textContent = 'Saved as one HTML file';
  } catch (e) {
    if (e.code !== 'declined') state.textContent = "The file wasn't saved";
  }
};
let sample = null;
(async () => {
  sample = await window.claude?.use?.('sample');
  $('ask').hidden = !sample;
})();
$('askf').onsubmit = async (e) => {
  e.preventDefault();
  const want = $('want').value.trim();
  if (!want || !sample) return;
  const b = $('askb');
  b.disabled = true;
  const note = (t) => {
    $('askn').textContent = t;
  };
  const code = (t) => /```(?:curtain)?\n([\s\S]*?)(?:```|$)/.exec(t)?.[1] ?? '';
  const talk = [
    {
      role: 'user',
      content: `${GUIDE}\n\n---\nYou write Curtain programs. Follow the guide exactly and use only what it lists. Here is a larger film for reference:\n\n\`\`\`curtain\n${EXAMPLES.opening_night}\`\`\`\n\nWrite a complete Curtain file for this request. If it describes something to see, make a film with a good camera, light and colour. If it describes a tool, make an app. Otherwise make a program with \`main\`. Answer with one code block and nothing else.\n\nRequest: ${want}`,
    },
  ];
  try {
    note('Claude is writing.');
    for (let k = 0; k < 4; k++) {
      const a = await sample(talk, {
        cache: false,
        onText: ({ text }) => {
          const c = code(text);
          if (c) {
            src.value = c;
            paint();
          }
        },
      });
      const c = code(a.text);
      if (!c) {
        note('Claude answered without code. Try describing it another way.');
        break;
      }
      choose('mine');
      src.value = c;
      keep();
      const r = live();
      if (r && !r.errors) {
        note(
          k
            ? `Done, after fixing ${k} round${k > 1 ? 's' : ''} of compiler errors.`
            : 'Done. It compiled the first time.',
        );
        reset();
        run();
        break;
      }
      if (k === 3) {
        note('It still has mistakes. They are marked in the code.');
        break;
      }
      note('The compiler found mistakes. Claude is fixing them.');
      talk.push(
        { role: 'assistant', content: a.text },
        {
          role: 'user',
          content: `The compiler says:\n${JSON.stringify((r?.errors || []).slice(0, 8).map(({ line, message, source, hint }) => ({ line, message, source, hint })))}\n\nSend the whole corrected file in one code block.`,
        },
      );
    }
  } catch (x) {
    note(
      x.code === 'rate_limited'
        ? 'You have reached your Claude limit for now. Try again later.'
        : x.code === 'not_granted'
          ? "Claude wasn't given permission, so nothing was written."
          : "Claude couldn't answer just now. Try again.",
    );
  }
  b.disabled = false;
};

// ---- speed ----
$('speed').hidden = false;
$('benchn').textContent = `Bars with a jagged end are too long to fit. ${BENCH.note}`;
const showTest = (b, btn) => {
  for (const x of $('picks').children) x.setAttribute('aria-pressed', x === btn);
  // Python is so far behind that its bar is cut off; otherwise nobody could compare the rest.
  const top = Math.max(...b.rows.filter((r) => r[0] !== 'Python').map((r) => r[1])) * 1.15;
  const rows = [...b.rows].sort((x, y) => x[1] - y[1]);
  if (!$('bench').childNodes.length)
    for (const _ of rows) {
      const r = mk('div', 'r'),
        h = mk('span');
      h.append(mk('i'));
      r.append(mk('span'), h, mk('span'));
      $('bench').append(r);
    }
  rows.forEach(([n, ms], k) => {
    const r = $('bench').children[k];
    r.classList.toggle('me', /^Curtain/.test(n));
    r.classList.toggle('cut', ms > top);
    r.children[0].textContent = n;
    r.querySelector('i').style.width = `${Math.min(100, (ms / top) * 100)}%`;
    r.children[2].textContent = ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms.toFixed(0)} ms`;
  });
};
BENCH.tests.forEach((b, k) => {
  const x = mk('button', '', b.name);
  x.onclick = () => showTest(b, x);
  $('picks').append(x);
  if (!k) showTest(b, x);
});

// ---- the stage at the top ----
const show = $('show');
const icon = (on) => {
  $('hold').setAttribute('aria-label', on ? 'Pause' : 'Play');
  $('hold')
    .querySelector('path')
    .setAttribute('d', on ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M7 4l13 8-13 8z');
};
// The page opens with a small recording, which any device can play. The graphics card only
// starts when somebody writes a name or wants to look around.
const reel = $('reel');
let star = null,
  inView = true;
const still = calm || navigator.connection?.saveData;
const reelPlay = (on) => {
  if (on) {
    // Phones get an upright recording, so that the letters fit.
    const tall = matchMedia('(max-width:640px)').matches;
    reel.src ||= new URL(tall ? 'img/premiere-tall.mp4' : 'img/premiere.mp4', import.meta.url).href;
    reel.play().then(
      () => icon(true),
      () => icon(false),
    );
  } else {
    reel.pause();
    icon(false);
  }
};
$('hold').hidden = false;
icon(false);
$('hold').onclick = () => {
  if (star?.film) star.playing ? star.pause() : star.play(true);
  else reelPlay(reel.paused);
};
let wasOn = !still;
new IntersectionObserver((x) => {
  inView = x[x.length - 1].isIntersecting;
  star?.visible(inView);
  if (star?.film) return;
  if (!inView) {
    wasOn = !reel.paused;
    reel.pause();
  } else if (wasOn) reelPlay(true);
}).observe(show.parentElement);
const frame_ = () => {
  if (!star) return;
  const r = show.getBoundingClientRect();
  star.zoom = Math.log(Math.max(1, 1.42 / (r.width / r.height)));
  star.look[2] = star.zoom;
  star.kick();
};
new ResizeObserver(frame_).observe(show);
function getStar() {
  if (star) return star;
  star = new FilmPlayer(show, (s) => {
    if (s.loaded) {
      show.classList.add('on');
      reel.pause();
    }
    if ('playing' in s) icon(s.playing);
    // Stop once the curtain is open: the name stays on stage and the device can rest.
    if (s.live && star.once && star.t > 5.2) {
      star.once = false;
      star.pause();
    }
  });
  star.fill = true;
  star.turn = 0.5; // further round, and the side curtains hide the name
  frame_();
  dragLook(show, star, () => (star.playing ? star.pause() : star.play(true)));
  return star;
}
async function raise(name, open) {
  const note = (t) => ($('namen').textContent = t);
  const p = getStar();
  if (!p.ok) return note("This device has no WebGL2 graphics, so the stage can't be drawn live here.");
  try {
    note('Getting the stage ready');
    await getShaper();
    await painted();
    const word = (name || 'Curtain').replace(/[\\"{}]/g, '');
    const code = EXAMPLES.premiere.replace('letters("Curtain")', `letters("${word}")`);
    const t0 = performance.now();
    const r = compileWeb('stage.ctn', code, load);
    if (r.errors)
      return note(
        /no letter/.test(r.errors[0].message)
          ? 'The font has no letters for that. Try English or Hindi.'
          : r.errors[0].message,
      );
    const ms = performance.now() - t0;
    await p.load({ info: r.info, shaders: r.shaders });
    p.seen = inView;
    p.t = open || calm ? 5.2 : 0.3;
    p.look = [0, 0, p.zoom || 0];
    p.once = true;
    p.reset();
    if (open || calm) p.kick();
    else p.play(true);
    $('turn').hidden = true;
    note(
      open
        ? 'Drag the stage to look around.'
        : `Compiled in ${ms.toFixed(0)} ms. Drag the stage to look around.`,
    );
  } catch (e) {
    console.error(e);
    note("The live stage couldn't start on this device.");
  }
}
$('turn').onclick = () => raise($('name').value.trim(), true);
$('namef').onsubmit = (e) => {
  e.preventDefault();
  const n = $('name').value.trim();
  raise(n);
  const u = new URL(location.href);
  if (n) u.searchParams.set('name', n);
  else u.searchParams.delete('name');
  try {
    history.replaceState(null, '', u);
  } catch {
    /* not allowed in some viewers */
  }
  $('top').scrollIntoView({ block: 'center' });
};
$('lines').textContent = EXAMPLES.premiere.trim().split('\n').length;

// ---- start ----
const fromLink = async () => {
  const h = new URLSearchParams(location.hash.slice(1));
  try {
    if (h.has('code')) return { code: await unzip(h.get('code')), pick: 'mine', go: true };
  } catch {
    /* a broken link opens the page as usual */
  }
  return EXAMPLES[h.get('try')] ? { code: EXAMPLES[h.get('try')], pick: h.get('try'), go: true } : null;
};
const begin = async (d = {}) => {
  const l = await fromLink();
  let code = d.code,
    k = d.pick;
  try {
    code ??= localStorage.getItem('curtain-code');
    k ??= localStorage.getItem('curtain-pick');
  } catch {
    /* fine */
  }
  if (l) ({ code, pick: k } = l);
  if (code == null || !code.trim()) {
    k = 'jewels';
    code = EXAMPLES[k];
  }
  src.value = code;
  choose(k || 'mine');
  paint();
  // The editor's film waits until you scroll to it, so the stage gets the whole graphics card.
  const near = new IntersectionObserver((x) => {
    if (!x.some((y) => y.isIntersecting)) return;
    near.disconnect();
    run();
  });
  near.observe($('stage'));
  if (l) $('try').scrollIntoView();
  const name = new URLSearchParams(location.search).get('name')?.slice(0, 16);
  if (name) {
    $('name').value = name;
    raise(name);
  }
};
addEventListener('hashchange', async () => {
  const l = await fromLink();
  if (!l) return;
  src.value = l.code;
  choose(l.pick);
  reset();
  run();
  $('try').scrollIntoView();
});
const hot = window.claude?.hot;
hot?.snapshot?.(() => ({ code: src.value, pick }));
if (hot?.ready) hot.ready(begin);
else begin(hot?.data ?? {});
