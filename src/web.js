// Builds one self-contained HTML file from a program: an app, a film, or a plain
// program with its output on the page. It needs no server and no internet.
import * as C from './index.js';
export const appGlue = (state) =>
  `use app\nvar __UI: Ui = Ui()\nvar __STATE: ${state} = ${state}()\nfn __app_frame() {\n  let a = args()\n  __UI.__begin(parse_int(a[0]) ?? -1, a[1], f32(parse_float(a[2]) ?? f64(0.0)))\n  app(mut __UI, mut __STATE)\n  write_out(bytes(__UI.out))\n}\n`;
export const kindOf = (src) =>
  /^fn app\s*\(/m.test(src) ? 'app' : /^film\b/m.test(src) ? 'film' : 'program';

// Compile for the browser. The result is plain data plus compiled bytes.
export function compileWeb(file, src, load, wanted) {
  const kind = wanted || kindOf(src);
  const out = { kind };
  let r;
  const roots = kind === 'film' ? C.FILM_ROOTS : kind === 'app' ? ['__app_frame'] : ['main'];
  const has3d = kind === 'app' && /^use film/m.test(src);
  r = C.check(
    file,
    src,
    load,
    { roots: [...roots, ...(has3d ? C.FILM_ROOTS : [])], all: true },
    kind === 'app'
      ? (ck) => {
          const d = ck.fns.get('app')?.find((x) => !x.std);
          const st = d?.params[1]?.type.name;
          if (!st || !ck.types.has(st))
            ck.errors.push(
              new C.Diag('E038', 'an app starts with `fn app(mut ui: Ui, mut s: State)`', d?.at, {
                hint: 'and a `struct State { ... }` whose fields all have default values',
              }),
            );
          else if (!ck.errors.length) ck.add('std/__app.ctn', appGlue(st), true);
        }
      : null,
  );
  if (!r.ok) return { errors: r.errors, warnings: r.warnings, ck: r.ck };
  const w = C.emitWasm(r.prog);
  Object.assign(out, {
    bytes: w.bytes,
    locs: w.locs,
    warnings: r.warnings,
    ck: r.ck,
    roots: r.prog.roots.map((x) => x.name),
  });
  if (kind === 'film' || has3d) {
    try {
      out.shaders = C.shaders(r);
    } catch (e) {
      if (!(e instanceof C.Diag)) throw e;
      return { errors: [C.describe(e, r.ck.files)], warnings: [], ck: r.ck };
    }
    out.info = filmInfo(out);
    if (r.ck.fns.get('sound').some((d) => !d.std)) {
      const s = C.check(file, src, load, { roots: ['__film_sound'] });
      const sw = C.emitWasm(s.prog, { release: true });
      out.sound = { bytes: sw.bytes, locs: sw.locs };
    }
  }
  return out;
}
function filmInfo(o) {
  let s = '';
  const i = C.loadWasm(new WebAssembly.Module(o.bytes), o.locs, {
    print: (x) => {
      s += x;
    },
  });
  i.exports.init();
  i.exports['root' + o.roots.indexOf('__film_info')]();
  const f = JSON.parse(s);
  return { ...f, w: f.size.w, h: f.size.h };
}

const b64 = (u) => {
  let s = '';
  for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192));
  return btoa(s);
};
const plain = (js) =>
  js
    .replace(/^export (class|function|const)/gm, '$1')
    .replace(/^import .*$/gm, '')
    .replace(/<\/script/g, '<\\/script');
export function webPage(file, src, load, asset) {
  const o = compileWeb(file, src, load);
  if (o.errors) return o;
  const title = o.info?.title || file.replace(/^.*[\\/]|\.\w+$/g, '');
  const esc = (s) =>
    s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const json = (x) => JSON.stringify(x).replace(/</g, '\\u003c');
  const data = json({
    kind: o.kind,
    bytes: b64(o.bytes),
    locs: o.locs,
    roots: o.roots,
    info: o.info,
    shaders: o.shaders && {
      ...o.shaders,
      words: o.shaders.words && b64(new Uint8Array(o.shaders.words.buffer)),
    },
    sound: o.sound && { bytes: b64(o.sound.bytes), locs: o.sound.locs },
  });
  return {
    warnings: o.warnings,
    html: `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes"><title>${esc(title)}</title>
<style>:root{color-scheme:light dark}*{box-sizing:border-box}body{margin:0;background:Canvas;color:CanvasText}pre.out{font:15px/1.5 ui-monospace,monospace;padding:20px;white-space:pre-wrap;margin:0}.film{max-width:1280px;margin:0 auto}
</style></head><body><div id="root"></div><script type="module">
${[C.BRAND.name && plain(asset('../src/wasm_host.js')), plain(asset('player.js')), plain(asset('app.js'))].join('\n')}
const D = ${data};
${START}
start(document.getElementById('root'), D);
</script></body></html>`,
  };
}
// Shared by web builds: turns compiled data into something on the page.
const START = `const un = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function start(root, D) {
  const css = document.createElement('style'); css.textContent = FILM_CSS + APP_CSS; document.head.append(css);
  if (D.shaders?.words) D.shaders.words = new Uint32Array(un(D.shaders.words).buffer);
  const film = D.shaders && { info: D.info, shaders: D.shaders, sound: D.sound ? () => pcm(D.sound) : null }; const pcm = (s) => { let b; const i = load(new WebAssembly.Module(un(s.bytes)), s.locs, { print() {}, bytes: (x) => { b = x; } }); i.exports.init(); i.exports.root0(); const v = new Int16Array(b.buffer, 0, b.length >> 1); return Float32Array.from(v, (x) => x / 32768); };
  if (D.kind === 'film') { root.className = 'film'; filmView(root, film); return; }
  const mod = await WebAssembly.compile(un(D.bytes));
  if (D.kind === 'app') { const dec = new TextDecoder(); let args = [], out = ''; const i = load(mod, D.locs, { print: (s) => console.log(s), bytes: (b) => { out = dec.decode(b); }, get args() { return args; } }); i.exports.init(); appView(root, (a) => { args = a; out = ''; i.exports.root0(); return out; }, { film: film && ((d) => filmView(d, film, { autoplay: true })) }); return; }
  const pre = document.createElement('pre'); pre.className = 'out'; root.append(pre); const i = load(mod, D.locs, { print: (s) => { pre.textContent += s; }, line: () => prompt(pre.textContent.split('\\n').pop() || 'Input'), args: [] }); try { i.exports.init(); i.exports.root0(); } catch (e) { pre.textContent += '\\npanic: ' + e.message + (e.at ? '\\n  at ' + e.at : ''); }
}`;
