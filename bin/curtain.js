#!/usr/bin/env node
// The `curtain` command.
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { spawnSync, spawn } from 'child_process';
import { fileURLToPath } from 'url';
import zlib from 'zlib';
import * as C from '../src/index.js';
import { EXPLAIN } from '../src/explain.js';
import { nodeAssets } from '../src/assets/node.js';
const { BRAND } = C;
const isSrc = (f) => f.endsWith(BRAND.ext) || f.endsWith(BRAND.oldExt); // the long ending from the first version still works
const bare = (f) => path.basename(f).replace(/\.(ctn|curtain)$/, '');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const X = BRAND.ext;
const argv = process.argv.slice(2);
const cmd = argv.shift();
const tty = !!process.stderr.isTTY && !process.env.NO_COLOR;
const c = (n, s) => (tty ? `\x1b[${n}m${s}\x1b[0m` : s);

// ---- options ----
const VAL = new Set([
  '-o',
  '--out',
  '--target',
  '--size',
  '--samples',
  '--look',
  '--from',
  '--to',
  '--still',
  '--fps',
]);
const opt = {};
const rest = [];
let pass = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--') {
    pass = argv.slice(i + 1);
    break;
  }
  if (VAL.has(a)) {
    opt[a.replace(/^-+/, '')] = argv[++i];
    if (argv[i] === undefined) die(`${a} needs a value`);
  } else if (a.startsWith('--')) opt[a.slice(2)] = true;
  else rest.push(a);
}
const out = opt.o || opt.out;
function die(msg, hint) {
  console.error(`${c('1;31', 'error')} ${msg}${hint ? `\n${c('32', 'help:')} ${hint}` : ''}`);
  process.exit(2);
}

export const load = (p, from) => {
  if (/^\.{1,2}\//.test(p) || isSrc(p)) {
    const f = path.relative(process.cwd(), path.resolve(path.dirname(from || '.'), p));
    return fs.existsSync(f) ? { file: f, src: fs.readFileSync(f, 'utf8') } : null;
  }
  const f = path.join(ROOT, 'std', p + '.ctn');
  return /^\w+$/.test(p) && fs.existsSync(f)
    ? { file: `std/${p}.ctn`, src: fs.readFileSync(f, 'utf8'), std: true }
    : null;
};
load.asset = nodeAssets();
function source(f) {
  if (!f) die('which file?', `${BRAND.cmd} ${cmd} main${X}`);
  if (!fs.existsSync(f) && fs.existsSync(f + X)) f += X;
  if (!fs.existsSync(f)) die(`there is no file \`${f}\``);
  return [path.normalize(f), fs.readFileSync(f, 'utf8')];
}
function report(r, quiet) {
  if (opt.json) {
    console.log(JSON.stringify({ ok: r.ok, errors: r.errors, warnings: r.warnings }, null, 1));
    return;
  }
  for (const e of r.errors) process.stderr.write(C.render(e, tty) + '\n');
  if (!quiet)
    for (const w of r.warnings)
      process.stderr.write(C.render(w, tty).replace(/error/, 'warning').replace('1;31m', '1;33m') + '\n');
  if (r.errors.length)
    process.stderr.write(
      `${c('1;31', `${r.errors.length} error${r.errors.length > 1 ? 's' : ''}`)}. ${r.errors.some((e) => EXPLAIN[e.code]) ? `\`${BRAND.cmd} explain ${r.errors.find((e) => EXPLAIN[e.code]).code}\` tells you more.` : ''}${r.errors.some((e) => e.fix) ? ` \`${BRAND.cmd} fix\` can apply the suggestions.` : ''}\n`,
    );
}
const need = (r) => {
  if (!r.ok) {
    report(r);
    process.exit(1);
  }
  return r;
};
const io = (args) => ({
  print: (s, fd) => {
    try {
      fs.writeSync(fd === 2 ? 2 : 1, s);
    } catch (e) {
      if (e.code === 'EPIPE') process.exit(0); // the reader, such as `head`, has seen enough
      throw e;
    }
  },
  bytes: (b) => {
    let o = 0;
    while (o < b.length) o += fs.writeSync(1, b, o);
  },
  read: (p) => {
    try {
      return fs.readFileSync(p);
    } catch {
      return null;
    }
  },
  write: (p, b) => {
    try {
      fs.writeFileSync(p, b);
      return true;
    } catch {
      return false;
    }
  },
  line: readLine,
  args,
});
let inBuf = '',
  inEnd = false;
function readLine() {
  for (;;) {
    const i = inBuf.indexOf('\n');
    if (i >= 0) {
      const l = inBuf.slice(0, i).replace(/\r$/, '');
      inBuf = inBuf.slice(i + 1);
      return l;
    }
    if (inEnd) {
      if (!inBuf) return null;
      const l = inBuf;
      inBuf = '';
      return l;
    }
    const b = Buffer.alloc(65536);
    let n = 0;
    try {
      n = fs.readSync(0, b);
    } catch (e) {
      if (e.code === 'EAGAIN') continue;
      n = 0;
    }
    if (!n) inEnd = true;
    else inBuf += b.toString('utf8', 0, n);
  }
}
function showPanic(e, files) {
  if (!(e instanceof C.Panic)) {
    if (/call stack/i.test(e.message)) {
      console.error(`${c('1;31', 'panic')} a function called itself too many times`);
      return;
    }
    throw e;
  }
  console.error(`${c('1;31', 'panic')} ${c('1', e.message)}`);
  if (e.at) {
    const m = /^(.*):(\d+):(\d+)$/.exec(e.at);
    console.error(`  ${c('36', '-->')} ${e.at}`);
    const l = files?.get(m[1])?.split('\n')[m[2] - 1];
    if (l) console.error(`   ${c('36', '|')} ${l.trim()}`);
  }
  for (const t of e.trace || []) console.error(`  in ${t}`);
}

// ---- native builds ----
let runtimeText;
const runtime = () =>
  (runtimeText ||= {
    core: fs.readFileSync(path.join(ROOT, 'runtime/curtain.h'), 'utf8'),
    simd: fs.readFileSync(path.join(ROOT, 'runtime/simd.h'), 'utf8'),
  });
const TARGETS = {
  windows: ['x86_64-windows-gnu', '.exe'],
  'windows-arm': ['aarch64-windows-gnu', '.exe'],
  mac: ['aarch64-macos', ''],
  'mac-intel': ['x86_64-macos', ''],
  linux: ['x86_64-linux-musl', ''],
  'linux-arm': ['aarch64-linux-musl', ''],
};
const has = (b, a = ['--version']) => {
  const r = spawnSync(b, a, { stdio: 'ignore' });
  return !r.error && r.status === 0;
};
function findCC(cross) {
  if (!cross) {
    if (process.env.CURTAIN_CC) return process.env.CURTAIN_CC.split(' ');
    for (const b of ['clang', 'gcc', 'cc']) if (has(b)) return [b];
  }
  if (has('zig', ['version'])) return ['zig', 'cc'];
  for (const p of ['python3', 'python'])
    if (has(p, ['-m', 'ziglang', 'version'])) return [p, '-m', 'ziglang', 'cc'];
  return null;
}
const cache = () => {
  const d = path.join(process.cwd(), '.curtain');
  fs.mkdirSync(d, { recursive: true });
  return d;
};
function native(prog, o = {}) {
  const t = o.target && TARGETS[o.target];
  if (o.target && !t)
    die(
      `unknown target \`${o.target}\``,
      `pick one of: web, wasm, native, ${Object.keys(TARGETS).join(', ')}`,
    );
  const cc = findCC(!!t);
  if (!cc)
    die(
      t ? 'building for another system needs Zig' : 'native builds need a C compiler',
      t
        ? 'pip install ziglang'
        : 'install clang or gcc, or run `pip install ziglang`. `ctn file.ctn` works without one',
    );
  const src = C.emitC(prog, {
    release: o.release,
    runtime: runtime(),
    saveBlob: (b) => {
      const f = path.join(cache(), crypto.createHash('sha1').update(b).digest('hex').slice(0, 16) + '.bin');
      if (!fs.existsSync(f)) fs.writeFileSync(f, b);
      return f.replace(/\\/g, '/');
    },
  });
  if (opt.verbose && prog.notes)
    console.error([...new Set(prog.notes)].map((n) => 'note: par_map ' + n).join('\n'));
  const flags = [
    '-w',
    '-std=gnu11',
    '-fwrapv',
    '-fno-strict-aliasing',
    '-fno-math-errno',
    o.release ? '-O3' : '-O1',
    ...(o.tune
      ? [cc[0] === 'zig' || cc.includes('ziglang') ? '-mcpu=native' : '-march=native', '-ffp-contract=fast']
      : ['-ffp-contract=off']),
    ...(t ? ['-target', t[0]] : []),
    ...(o.release && !t ? [] : []),
  ];
  const key = crypto
    .createHash('sha1')
    .update(src + flags.join() + cc.join())
    .digest('hex')
    .slice(0, 16);
  const dir = cache();
  const cf = path.join(dir, key + '.c'),
    bin = path.join(dir, key + (t ? t[1] : process.platform === 'win32' ? '.exe' : ''));
  if (!fs.existsSync(bin)) {
    fs.writeFileSync(cf, src);
    const r = spawnSync(
      cc[0],
      [
        ...cc.slice(1),
        ...flags,
        cf,
        '-o',
        bin,
        ...(o.target?.startsWith('windows') || process.platform === 'win32' ? [] : ['-lm', '-lpthread']),
      ],
      { encoding: 'utf8' },
    );
    if (r.status !== 0)
      die(
        `the C compiler failed:\n${(r.stderr || r.error?.message || '').slice(0, 3000)}`,
        'this is a bug in Curtain, please report it with your source file',
      );
    if (!opt.keep) fs.unlinkSync(cf);
  }
  return bin;
}

// ---- commands ----
const cmds = {
  async run() {
    const [f, src] = source(rest[0]);
    const { kindOf } = await import('../src/web.js');
    if (kindOf(src) !== 'program' && !/^fn main\b/m.test(src)) {
      // apps and films open in the browser
      const o = path.join(cache(), bare(f) + '.html');
      opt.target = 'web';
      opt.o = o;
      await cmds.build();
      const [b, ...a] =
        process.platform === 'win32'
          ? ['cmd', '/c', 'start', '']
          : process.platform === 'darwin'
            ? ['open']
            : ['xdg-open'];
      const p = spawn(b, [...a, path.resolve(o)], { stdio: 'ignore', detached: true });
      p.on('error', () => console.log(`Open ${path.resolve(o)} in a browser.`));
      p.unref();
      return;
    }
    const args = pass || rest.slice(1);
    const r = need(C.check(f, src, load, { roots: ['main'], all: true }));
    if (r.warnings.length) report(r);
    if (opt.release || opt.native) {
      const p = spawnSync(native(r.prog, { release: !!opt.release, tune: !!opt.release }), args, {
        stdio: 'inherit',
      });
      process.exit(p.status ?? 1);
    }
    const w = C.emitWasm(r.prog);
    try {
      const i = C.loadWasm(new WebAssembly.Module(w.bytes), w.locs, io(args));
      i.exports.init();
      i.exports.root0();
    } catch (e) {
      showPanic(e, r.ck.files);
      process.exit(101);
    }
  },
  async build() {
    const [f, src] = source(rest[0]);
    const base = bare(f);
    const t = opt.target || 'native';
    if (t === 'web') {
      const { webPage } = await import('../src/web.js');
      const page = webPage(f, src, load, (p) => fs.readFileSync(path.join(ROOT, 'web', p), 'utf8'));
      if (page.errors) {
        report(page);
        process.exit(1);
      }
      const o = opt.o || opt.out || base + '.html';
      fs.writeFileSync(o, page.html);
      return done(o, `opens in any browser: Windows, Mac, Linux, Android, iPhone`);
    }
    const r = need(C.check(f, src, load, { roots: ['main'], all: true }));
    if (r.warnings.length) report(r);
    if (t === 'wasm') {
      const w = C.emitWasm(r.prog, { release: !!opt.release });
      const o = out || base + '.wasm';
      fs.writeFileSync(o, w.bytes);
      return done(o);
    }
    if (t === 'c') {
      const o = out || base + '.c';
      fs.writeFileSync(o, C.emitC(r.prog, { release: !!opt.release, runtime: runtime() }));
      return done(o);
    }
    const b = native(r.prog, { release: !opt.debug, tune: !!opt.tune, target: t === 'native' ? null : t });
    const o =
      out ||
      base +
        (t === 'native'
          ? process.platform === 'win32'
            ? '.exe'
            : ''
          : (rest.length && TARGETS[t] ? `-${t}` : '') + TARGETS[t][1]);
    fs.copyFileSync(b, o);
    fs.chmodSync(o, 0o755);
    done(o, t === 'native' ? '' : `for ${t}`);
  },
  check() {
    const files = rest.length ? rest : [undefined];
    let bad = false;
    for (const x of files) {
      const [f, src] = source(x);
      const r = C.check(f, src, load);
      report(r);
      if (!r.ok) bad = true;
      else if (!opt.json) console.log(`${c('32', 'ok')} ${f}`);
    }
    process.exit(bad ? 1 : 0);
  },
  test() {
    const list = (rest.length ? rest : ['.']).flatMap((p) =>
      fs.existsSync(p) && fs.statSync(p).isDirectory()
        ? fs
            .readdirSync(p, { recursive: true })
            .filter((x) => isSrc(String(x)) && !/node_modules|\.curtain/.test(path.dirname(String(x))))
            .map((x) => path.join(p, String(x)))
        : [p],
    );
    const memo = path.join(cache(), 'tests.json');
    let old = {};
    try {
      old = JSON.parse(fs.readFileSync(memo, 'utf8'));
    } catch {
      /* first run */
    }
    let ran = 0,
      failed = 0,
      kept = 0;
    const res = [];
    for (const x of list) {
      const [f, src] = source(x);
      if (!/^test /m.test(src)) continue;
      const r = C.check(f, src, load, { all: true });
      if (!r.ok) {
        report(r);
        failed++;
        continue;
      }
      C.graph(r.ck);
      const w = C.emitWasm(r.prog);
      const mod = new WebAssembly.Module(w.bytes);
      const base = r.prog.roots.length - r.prog.tests.length;
      r.prog.tests.forEach((t, i) => {
        const id = `${f}:${t.decl.name}`;
        const h = BRAND.version + C.closure(t.decl);
        if (old[id] === h && !opt.all) {
          kept++;
          return;
        }
        ran++;
        const t0 = performance.now();
        try {
          const inst = C.loadWasm(mod, w.locs, io([]));
          inst.exports.init();
          inst.exports[`root${base + i}`]();
          old[id] = h;
          res.push({ test: t.decl.name, file: f, ok: true });
          if (!opt.json)
            console.log(
              `${c('32', 'pass')} ${t.decl.name} ${c('2', (performance.now() - t0).toFixed(1) + ' ms')}`,
            );
        } catch (e) {
          failed++;
          delete old[id];
          res.push({ test: t.decl.name, file: f, ok: false, message: e.message, at: e.at });
          if (!opt.json) {
            console.log(`${c('1;31', 'FAIL')} ${t.decl.name}`);
            showPanic(e, r.ck.files);
          }
        }
      });
    }
    fs.writeFileSync(memo, JSON.stringify(old));
    if (opt.json)
      console.log(JSON.stringify({ ok: !failed, ran, failed, unchanged: kept, results: res }, null, 1));
    else
      console.log(
        `\n${failed ? c('1;31', failed + ' failed') : c('32', 'all good')}: ran ${ran}, skipped ${kept} that your changes can't affect`,
      );
    process.exit(failed ? 1 : 0);
  },
  impact() {
    const [f, src] = source(rest[0]);
    const r = need(C.check(f, src, load));
    const { own } = C.graph(r.ck);
    let targets, note;
    const snap = path.join(cache(), 'snapshot.json');
    if (rest[1]) {
      targets = own.filter(
        (d) => d.name === rest[1] || (d.k === 'enum' && d.variants.some((v) => v.name === rest[1])),
      );
      if (!targets.length) die(`there is no \`${rest[1]}\` in ${f}`);
      note = `Changing ${c('1', C.label(targets[0]))} affects:`;
    } else {
      let old = {};
      try {
        old = JSON.parse(fs.readFileSync(snap, 'utf8'));
      } catch {
        /* none yet */
      }
      const was = old[f];
      const now = Object.fromEntries(
        own.map((d) => [C.label(d) + '|' + (d.params || []).length, C.fingerprint(d)]),
      );
      old[f] = now;
      fs.writeFileSync(snap, JSON.stringify(old));
      if (!was)
        return console.log(
          `Saved a snapshot of ${f}. Edit it, then run this again to see what your edit affects.`,
        );
      targets = own.filter((d) => was[C.label(d) + '|' + (d.params || []).length] !== C.fingerprint(d));
      if (!targets.length) return console.log('Nothing changed since the last look.');
      note = `You changed ${targets.map((d) => c('1', C.label(d))).join(', ')}. That affects:`;
    }
    const list = C.impact(r.ck, targets);
    if (opt.json)
      return console.log(
        JSON.stringify({ changed: targets.map(C.label), affects: list.map(({ decl, ...x }) => x) }, null, 1),
      );
    console.log(note);
    if (!list.length) return console.log('  nothing else');
    for (const x of list)
      console.log(
        `${'  '.repeat(x.step)}${x.what}  ${c('2', `uses ${x.via} on line${x.places.length > 1 ? 's' : ''} ${[...new Set(x.places.map((p) => p.line))].join(', ')}`)}`,
      );
    console.log(`\n${list.length} affected, ${own.length - list.length - targets.length} untouched.`);
  },
  rename() {
    const [f, src] = source(rest[0]);
    const [, a, b] = rest;
    if (!a || !b) die('say the old and the new name', `${BRAND.cmd} rename ${f} old new`);
    const r = need(C.check(f, src, load));
    let x;
    try {
      x = C.rename(src, f, a, b, r.ck);
    } catch (e) {
      die(e.message);
    }
    const q = C.check(f, x.src, load);
    if (!q.ok) {
      report(q);
      die('that rename would break the program, so nothing was changed');
    }
    fs.writeFileSync(f, x.src);
    console.log(
      `Renamed ${a} to ${b} in ${x.count} place${x.count === 1 ? '' : 's'}. The program still checks.`,
    );
  },
  fix() {
    const [f, src0] = source(rest[0]);
    let src = src0,
      n = 0;
    for (let k = 0; k < 20; k++) {
      const r = C.check(f, src, load);
      const fx = r.errors.map((e) => e.fix).filter((x) => x && x.file === f);
      if (!fx.length) break;
      const x = fx[0];
      src = src.slice(0, x.pos) + x.text + src.slice(x.end);
      n++;
    }
    if (n) fs.writeFileSync(f, src);
    const r = C.check(f, src, load);
    console.log(n ? `Applied ${n} suggestion${n > 1 ? 's' : ''}.` : 'There was nothing I could fix safely.');
    report(r);
    process.exit(r.ok ? 0 : 1);
  },
  fmt() {
    for (const x of rest) {
      const [f, src] = source(x);
      const o = C.format(src, f);
      if (o !== src) fs.writeFileSync(f, o);
      console.log(`${o !== src ? 'formatted' : 'unchanged'} ${f}`);
    }
  },
  explain() {
    const e = EXPLAIN[(rest[0] || '').toUpperCase()];
    if (!e)
      die(`no explanation for \`${rest[0] || ''}\``, `these have one: ${Object.keys(EXPLAIN).join(' ')}`);
    console.log(`${c('1', rest[0].toUpperCase() + ': ' + e[0])}\n\n${e[1]}`);
  },
  guide() {
    console.log(fs.readFileSync(path.join(ROOT, 'docs', 'AI-GUIDE.md'), 'utf8'));
  },
  new() {
    const n = rest[0] || die('what should it be called?', `${BRAND.cmd} new hello`);
    const kind = opt.film ? 'film' : opt.app ? 'app' : 'main';
    if (fs.existsSync(n)) die(`\`${n}\` already exists`);
    fs.mkdirSync(n, { recursive: true });
    fs.copyFileSync(
      path.join(ROOT, 'examples', { film: 'first_film', app: 'counter', main: 'hello' }[kind] + X),
      path.join(n, 'main' + X),
    );
    console.log(
      `Created ${n}/main${X}. Try: ${BRAND.cmd} ${kind === 'film' ? 'film' : kind === 'app' ? 'build --target web' : 'run'} ${n}/main${X}`,
    );
  },
  async film() {
    const [f, src] = source(rest[0]);
    const r = need(C.check(f, src, load, { roots: ['__film_info'], all: true }));
    let info = '';
    {
      const w = C.emitWasm(r.prog);
      const i = C.loadWasm(new WebAssembly.Module(w.bytes), w.locs, {
        print: (s) => {
          info += s;
        },
      });
      i.exports.init();
      i.exports.root0();
    }
    const film = JSON.parse(info);
    let { w: W, h: H } = film.size,
      { fps, length: len, samples: spp } = film;
    if (opt.size) {
      const m = /^(\d+)x(\d+)$/.exec(opt.size) || die('--size looks like 1920x1080');
      W = +m[1];
      H = +m[2];
    }
    W &= ~1;
    H &= ~1;
    if (opt.fps) fps = +opt.fps;
    const look = opt.look || 'fast';
    if (!['fast', 'film'].includes(look)) die('--look is `fast` or `film`');
    const mode = look === 'film' ? 1 : 0;
    const n = opt.samples ? +opt.samples : mode ? spp : 4;
    const bin = native(need(C.check(f, src, load, { roots: ['__film_frames'] })).prog, {
      release: true,
      tune: true,
    });
    const t0 = Date.now();
    const frame = W * H * 3;
    const base = bare(f);
    if (opt.still !== undefined) {
      const k = Math.round(parseFloat(opt.still) * fps);
      const p = spawnSync(bin, [W, H, fps, n, mode, k].map(String), { maxBuffer: frame + 1024 });
      if (p.status) {
        process.stderr.write(p.stderr);
        process.exit(1);
      }
      const o = out || base + '.png';
      fs.writeFileSync(o, png(p.stdout, W, H));
      return done(o, `${W}x${H}, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    }
    const a = Math.round(parseFloat(opt.from || 0) * fps),
      b = Math.round((opt.to ? parseFloat(opt.to) : len) * fps);
    const o = out || base + '.mp4';
    const ff = has('ffmpeg', ['-version']);
    let wav = null;
    if (r.ck.fns.get('sound').some((d) => !d.std)) {
      const sb = native(need(C.check(f, src, load, { roots: ['__film_sound'] })).prog, {
        release: true,
        tune: true,
      });
      const s = spawnSync(sb, [], { maxBuffer: 1 << 30 }).stdout.subarray(
        Math.round((a / fps) * 48000) * 2,
        Math.round((b / fps) * 48000) * 2,
      );
      const h = Buffer.alloc(44);
      h.write('RIFF', 0);
      h.writeUInt32LE(36 + s.length, 4);
      h.write('WAVEfmt ', 8);
      h.writeUInt32LE(16, 16);
      h.writeUInt16LE(1, 20);
      h.writeUInt16LE(1, 22);
      h.writeUInt32LE(48000, 24);
      h.writeUInt32LE(96000, 28);
      h.writeUInt16LE(2, 32);
      h.writeUInt16LE(16, 34);
      h.write('data', 36);
      h.writeUInt32LE(s.length, 40);
      wav = path.join(cache(), 'sound.wav');
      fs.writeFileSync(wav, Buffer.concat([h, s]));
    }
    let sink, dir;
    if (ff) {
      sink = spawn(
        'ffmpeg',
        [
          '-y',
          '-loglevel',
          'error',
          '-f',
          'rawvideo',
          '-pix_fmt',
          'rgb24',
          '-s',
          `${W}x${H}`,
          '-r',
          String(fps),
          '-i',
          '-',
          ...(wav ? ['-i', wav, '-c:a', 'aac', '-b:a', '192k', '-shortest'] : []),
          '-c:v',
          'libx264',
          '-preset',
          'medium',
          '-crf',
          '17',
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          '+faststart',
          o,
        ],
        { stdio: ['pipe', 'inherit', 'inherit'] },
      );
    } else {
      dir = o.replace(/\.\w+$/, '') + '_frames';
      fs.mkdirSync(dir, { recursive: true });
    }
    const p = spawn(
      bin,
      [W, H, fps, n, mode, ...Array.from({ length: b - a }, (_, i) => a + i)].map(String),
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    let got = 0,
      held = [],
      size = 0;
    for await (const d of p.stdout) {
      if (sink) {
        if (!sink.stdin.write(d)) await new Promise((s) => sink.stdin.once('drain', s));
      } else {
        held.push(d);
        size += d.length;
        while (size >= frame) {
          const all = Buffer.concat(held);
          fs.writeFileSync(
            path.join(dir, String(Math.floor(got / frame)).padStart(5, '0') + '.png'),
            png(all.subarray(0, frame), W, H),
          );
          held = [all.subarray(frame)];
          size -= frame;
          got += frame;
        }
      }
      if (sink) got += d.length;
      const k = Math.floor(got / frame);
      const el = (Date.now() - t0) / 1000;
      if (process.stderr.isTTY)
        process.stderr.write(
          `\r${k}/${b - a} frames, ${(el / Math.max(k, 1)).toFixed(2)}s each, ${Math.round((el / Math.max(k, 1)) * (b - a - k))}s left   `,
        );
      else if (Math.floor((k / (b - a)) * 10) > (sink?.tenth || 0) && sink) {
        sink.tenth = Math.floor((k / (b - a)) * 10);
        console.error(`${sink.tenth * 10}% (${k} of ${b - a} frames, ${el.toFixed(0)}s)`);
      }
    }
    if (sink) {
      sink.stdin.end();
      await new Promise((s) => sink.on('close', s));
    }
    if (process.stderr.isTTY) process.stderr.write('\r\x1b[K');
    if (wav) fs.unlinkSync(wav);
    done(
      sink ? o : dir,
      `${b - a} frames of ${W}x${H} in ${((Date.now() - t0) / 1000).toFixed(0)}s${sink ? '' : '. Install ffmpeg to get a video file'}`,
    );
  },
  help() {
    console.log(`${c('1', BRAND.name)} ${BRAND.version}\n
  ${BRAND.cmd} file${X}                  run it, like \`python file.py\`
  ${BRAND.cmd} run file${X}              run it right away
  ${BRAND.cmd} build file${X}            make a program (--target web, windows, mac, linux, linux-arm, wasm)
  ${BRAND.cmd} film file${X}             render a 3D film to MP4 (--look film, --size 1080x1920, --still 2)
  ${BRAND.cmd} check file${X}            find mistakes without running (--json for tools and AI)
  ${BRAND.cmd} fix file${X}              apply the suggested fixes
  ${BRAND.cmd} test                      run the tests your change can affect (--all for every one)
  ${BRAND.cmd} impact file${X} [name]    show what a change affects
  ${BRAND.cmd} rename file${X} old new   rename everywhere, safely
  ${BRAND.cmd} fmt file${X}              tidy the indentation
  ${BRAND.cmd} explain E101              more about an error
  ${BRAND.cmd} new name [--film|--app]   start a project
  ${BRAND.cmd} guide                     the whole language on one page, for AI assistants`);
  },
};
function done(o, note) {
  console.log(`${c('32', 'made')} ${o}${note ? ` ${c('2', `(${note})`)}` : ''}`);
}
function png(raw, W, H) {
  const tab = (png.t ||= Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  }));
  const chunk = (n, d) => {
    const o = Buffer.alloc(12 + d.length);
    o.writeUInt32BE(d.length, 0);
    o.write(n, 4);
    d.copy(o, 8);
    let x = ~0;
    for (let i = 4; i < 8 + d.length; i++) x = tab[(x ^ o[i]) & 255] ^ (x >>> 8);
    o.writeUInt32BE(~x >>> 0, 8 + d.length);
    return o;
  };
  const ih = Buffer.alloc(13);
  ih.writeUInt32BE(W, 0);
  ih.writeUInt32BE(H, 4);
  ih[8] = 8;
  ih[9] = 2;
  const rows = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) raw.copy(rows, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ih),
    chunk('IDAT', zlib.deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
process.stdout.on('error', () => process.exit(0));
if (cmd === '--version' || cmd === '-v' || cmd === 'version') console.log(`${BRAND.name} ${BRAND.version}`);
else if (!cmd || cmd === '--help' || cmd === '-h') cmds.help();
else if (cmds[cmd]) await cmds[cmd]();
else if (isSrc(cmd)) {
  rest.unshift(cmd);
  await cmds.run();
} else die(`unknown command \`${cmd}\``, `${BRAND.cmd} help`);
