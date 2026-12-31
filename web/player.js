// Plays a Curtain film on the graphics card.
// * Playing: the fast look, at whatever resolution this device can keep smooth.
// * Paused: one sharp picture, drawn a strip at a time.
// * With `fineOn`: the film look. Light paths keep adding up until it turns photographic.
// * Dragging turns the camera.
const VERT =
  '#version 300 es\nvoid main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }';
const TOP =
  '#version 300 es\nprecision highp float; precision highp int; precision highp sampler2D;\nout vec4 o; uniform vec2 uRes;\n';
const TOOLS = {
  // Take the surface colour out before cleaning, so that patterns stay sharp.
  prep: `uniform sampler2D uA, uC; uniform float uN;
void main() { ivec2 p = ivec2(gl_FragCoord.xy); vec4 a = texelFetch(uA, p, 0); vec3 k = a.rgb / (texelFetch(uC, p, 0).rgb + 0.01);
  float y = dot(k, vec3(0.3, 0.6, 0.1)); o = vec4(k, max(a.a - y * y, 0.0) / max(uN - 1.0, 1.0) + (uN < 4.0 ? 0.3 * y * y / uN : 0.0)); }`,
  // Average neighbours that belong to the same surface.
  clean: `uniform sampler2D uA, uB; uniform int uGap;
void main() { ivec2 p = ivec2(gl_FragCoord.xy), hi = ivec2(uRes) - 1; vec4 a = texelFetch(uA, p, 0), g = texelFetch(uB, p, 0);
  float zx = min(abs(texelFetch(uB, min(p + ivec2(1, 0), hi), 0).w - g.w), abs(g.w - texelFetch(uB, max(p - ivec2(1, 0), ivec2(0)), 0).w));
  float zy = min(abs(texelFetch(uB, min(p + ivec2(0, 1), hi), 0).w - g.w), abs(g.w - texelFetch(uB, max(p - ivec2(0, 1), ivec2(0)), 0).w));
  float y = dot(a.rgb, vec3(0.3, 0.6, 0.1)), loose = 1.0 / (4.0 * sqrt(max(a.w, 0.0)) + 0.004 + 0.01 * y);
  float K[3] = float[3](0.375, 0.25, 0.0625); vec4 s = vec4(a.rgb, a.w * 0.140625) * 0.140625; float w = 0.140625;
  for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) { ivec2 q = p + ivec2(i, j) * uGap;
    if ((i == 0 && j == 0) || any(lessThan(q, ivec2(0))) || any(greaterThan(q, hi))) continue;
    vec4 c = texelFetch(uA, q, 0), k = texelFetch(uB, q, 0);
    float far = abs(k.w - g.w) / ((zx * float(abs(i)) + zy * float(abs(j))) * float(uGap) * 1.5 + 0.004 * g.w + 0.0005);
    float m = K[abs(i)] * K[abs(j)] * pow(clamp(dot(g.xyz, k.xyz), 0.0, 1.0), 64.0) * exp(-min(far + abs(dot(c.rgb, vec3(0.3, 0.6, 0.1)) - y) * loose, 40.0));
    s += vec4(c.rgb * m, c.w * m * m); w += m; }
  o = vec4(s.rgb / w, s.w / (w * w)); }`,
  remix: `uniform sampler2D uA, uC; void main() { ivec2 p = ivec2(gl_FragCoord.xy); o = vec4(texelFetch(uA, p, 0).rgb * (texelFetch(uC, p, 0).rgb + 0.01), 1.0); }`,
  smaller: `uniform sampler2D uA; uniform vec2 uStep; void main() { vec2 q = gl_FragCoord.xy / uRes; vec2 d = uStep * 0.5;
  o = 0.25 * (texture(uA, q + d) + texture(uA, q - d) + texture(uA, q + vec2(d.x, -d.y)) + texture(uA, q + vec2(-d.x, d.y))); }`,
  smear: `uniform sampler2D uA; uniform vec2 uStep; void main() { vec2 q = gl_FragCoord.xy / uRes; float K[5] = float[5](0.2270270, 0.1945946, 0.1216216, 0.0540541, 0.0162162);
  o = texture(uA, q) * K[0]; for (int i = 1; i < 5; i++) o += (texture(uA, q + uStep * float(i)) + texture(uA, q - uStep * float(i))) * K[i]; }`,
  glare: `uniform sampler2D uA, uB, uC, uD, uE; uniform float uAmount; void main() { vec2 q = gl_FragCoord.xy / uRes;
  o = mix(texture(uA, q), (texture(uB, q) + texture(uC, q) + texture(uD, q) + texture(uE, q)) * 0.25, uAmount); }`,
};
export class FilmPlayer {
  constructor(canvas, onState) {
    this.c = canvas;
    this.on = onState || (() => {});
    this.t = 0;
    this.look = [0, 0, 0];
    this.playing = false;
    this.scale = 0.4;
    this.fineOn = false;
    this.slow = 0;
    this.raf = 0;
    this.audio = null;
    this.dead = false;
    this.seen = true;
    this.pool = new Map();
    this.g = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    const g = this.g;
    if (!g) return;
    this.full = g.getExtension('EXT_color_buffer_float');
    this.half = this.full || g.getExtension('EXT_color_buffer_half_float');
    this.par = g.getExtension('KHR_parallel_shader_compile');
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.dead = true;
      this.on({ busy: 'The graphics card took a break. Reload the page to continue.' });
    });
  }
  get ok() {
    return !!this.g && !!this.half;
  }
  build(src) {
    const g = this.g;
    const mk = (k, s) => {
      const x = g.createShader(k);
      g.shaderSource(x, s);
      g.compileShader(x);
      return x;
    };
    const p = g.createProgram(),
      f = mk(g.FRAGMENT_SHADER, src);
    g.attachShader(p, mk(g.VERTEX_SHADER, VERT));
    g.attachShader(p, f);
    g.linkProgram(p);
    return { p, f, u: {} };
  }
  async ready(q) {
    const g = this.g;
    while (this.par && !g.getProgramParameter(q.p, this.par.COMPLETION_STATUS_KHR)) {
      await new Promise((r) => setTimeout(r, 30));
      if (this.dead || g.isContextLost()) return false;
    }
    if (!g.getProgramParameter(q.p, g.LINK_STATUS))
      throw new Error(
        g.getShaderInfoLog(q.f) || g.getProgramInfoLog(q.p) || 'the graphics driver rejected the shader',
      );
    return true;
  }
  async load(film) {
    const my = (this.token = {}),
      g = this.g;
    this.on({ busy: 'Preparing for your graphics card' });
    this.tools ||= Object.fromEntries(Object.entries(TOOLS).map(([k, s]) => [k, this.build(TOP + s)]));
    const fast = this.build(film.shaders.fast),
      grade = this.build(film.shaders.grade);
    const ok = (await this.ready(fast)) && (await this.ready(grade));
    if (this.token !== my || !ok) return;
    for (const k of ['fast', 'grade', 'fine']) if (this[k]) g.deleteProgram(this[k].p);
    Object.assign(this, { fast, grade, fine: null, noFine: false, film, pcm: null });
    if (this.words) g.deleteTexture(this.words);
    const w = film.shaders.words;
    this.words = null;
    if (w) {
      const W = 2048,
        H = Math.ceil(w.length / W);
      const all = new Uint32Array(W * H);
      all.set(w);
      this.words = g.createTexture();
      g.activeTexture(g.TEXTURE7);
      g.bindTexture(g.TEXTURE_2D, this.words);
      g.texImage2D(g.TEXTURE_2D, 0, g.R32UI, W, H, 0, g.RED_INTEGER, g.UNSIGNED_INT, all);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.NEAREST);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.NEAREST);
    }
    this.t = Math.min(this.t, film.info.length);
    this.fit();
    this.busy = true;
    const going = await this.probe();
    if (this.token !== my || !going) return;
    this.busy = false;
    this.reset();
    this.on({ busy: null, loaded: true });
    this.kick();
  }
  // Time a tiny picture, so the first real frame already has a size this device can manage.
  async probe() {
    const my = this.token,
      g = this.g,
      px = new Float32Array(4);
    const go = (w, h) => {
      const t = performance.now(),
        x = this.target('probe', w, h);
      this.pass(this.fast, x, {});
      g.readPixels(0, 0, 1, 1, g.RGBA, g.FLOAT, px);
      return performance.now() - t;
    };
    // The first drawing is slow, because the driver finishes its own compiling. Wait without holding up the page.
    this.pass(this.fast, this.target('probe', 16, 9), {});
    if (!(await this.drawn()) || this.token !== my) return false;
    const was = this.t;
    this.t = this.film.info.length / 2;
    const first = go(16, 9);
    // Below about a millisecond the clock and the wait for the card say more than the drawing does.
    this.cost =
      first > 12 ? first / (16 * 9) : Math.max(0.15, Math.min(go(128, 72), go(128, 72)) - 0.7) / (128 * 72);
    this.t = was;
    this.scale = this.room(11, 0.14);
    this.weak = this.scale < 0.3;
    // Not even a stamp-sized picture would move.
    this.stuck = this.cost * this.c.width * this.c.height * 0.0144 > 220;
    return true;
  }
  // Has the card finished everything so far? Asks now and then instead of blocking.
  async drawn() {
    const g = this.g,
      s = g.fenceSync(g.SYNC_GPU_COMMANDS_COMPLETE, 0);
    g.flush();
    while (g.clientWaitSync(s, 0, 0) === g.TIMEOUT_EXPIRED) {
      await new Promise((r) => setTimeout(r, 12));
      if (this.dead || g.isContextLost()) return false;
    }
    g.deleteSync(s);
    return true;
  }
  // The largest share of the full size that can be drawn in `ms`.
  room(ms, least) {
    return Math.min(1, Math.max(least, Math.sqrt(ms / (this.cost * this.c.width * this.c.height))));
  }
  // A named place to draw into, remade when its size changes. `n` pictures at once.
  target(name, w, h, n = 1, exact = false) {
    const g = this.g;
    let x = this.pool.get(name);
    if (x && x.w === w && x.h === h) return x;
    if (x) {
      x.tex.forEach((t) => g.deleteTexture(t));
      g.deleteFramebuffer(x.f);
    }
    const f = g.createFramebuffer();
    g.bindFramebuffer(g.FRAMEBUFFER, f);
    const tex = Array.from({ length: n }, (_, i) => {
      const t = g.createTexture();
      g.activeTexture(g.TEXTURE0);
      g.bindTexture(g.TEXTURE_2D, t);
      g.texStorage2D(g.TEXTURE_2D, 1, exact && this.full ? g.RGBA32F : g.RGBA16F, w, h);
      const k = exact ? g.NEAREST : g.LINEAR;
      for (const [a, b] of [
        [g.TEXTURE_MIN_FILTER, k],
        [g.TEXTURE_MAG_FILTER, k],
        [g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE],
        [g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE],
      ])
        g.texParameteri(g.TEXTURE_2D, a, b);
      g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0 + i, g.TEXTURE_2D, t, 0);
      return t;
    });
    g.drawBuffers(tex.map((_, i) => g.COLOR_ATTACHMENT0 + i));
    this.pool.set(name, (x = { w, h, f, tex }));
    return x;
  }
  pass(q, to, textures, set = {}, tile) {
    const g = this.g;
    const u = (n) => (q.u[n] ??= g.getUniformLocation(q.p, n));
    const [w, h] = to ? [to.w, to.h] : [this.c.width, this.c.height];
    g.bindFramebuffer(g.FRAMEBUFFER, to ? to.f : null);
    g.viewport(0, 0, w, h);
    g.useProgram(q.p);
    g.uniform2f(u('uRes'), w, h);
    Object.entries(textures).forEach(([n, t], i) => {
      g.activeTexture(g.TEXTURE0 + i);
      g.bindTexture(g.TEXTURE_2D, t);
      g.uniform1i(u(n), i);
    });
    if (this.words) {
      g.activeTexture(g.TEXTURE7);
      g.bindTexture(g.TEXTURE_2D, this.words);
      g.uniform1i(u('uData'), 7);
    }
    g.uniform1f(u('uTime'), this.t);
    g.uniform3f(u('uLook'), ...this.look);
    for (const [n, v] of Object.entries(set))
      if (Array.isArray(v)) g.uniform2f(u(n), ...v);
      else if (n === 'uGap' || n === 'uSample') g.uniform1i(u(n), v);
      else g.uniform1f(u(n), v);
    if (tile) {
      g.enable(g.SCISSOR_TEST);
      g.scissor(...tile);
    }
    g.drawArrays(g.TRIANGLES, 0, 3);
    if (tile) g.disable(g.SCISSOR_TEST);
  }
  // Glow around bright spots, then develop the picture onto the page.
  show(x) {
    const amount = this.film.info.glare ?? 0;
    let img = x.tex[0];
    if (amount > 0) {
      let src = x;
      const soft = [];
      for (let k = 0; k < 5; k++) {
        const w = Math.max(4, src.w >> 1),
          h = Math.max(4, src.h >> 1);
        const a = this.target('s' + k, w, h),
          b = this.target('r' + k, w, h);
        this.pass(this.tools.smaller, a, { uA: src.tex[0] }, { uStep: [1 / src.w, 1 / src.h] });
        if (k) {
          this.pass(this.tools.smear, b, { uA: a.tex[0] }, { uStep: [1 / w, 0] });
          this.pass(this.tools.smear, a, { uA: b.tex[0] }, { uStep: [0, 1 / h] });
          soft.push(a.tex[0]);
        }
        src = a;
      }
      const to = this.target('glare', x.w, x.h);
      this.pass(
        this.tools.glare,
        to,
        { uA: img, uB: soft[0], uC: soft[1], uD: soft[2], uE: soft[3] },
        { uAmount: amount },
      );
      img = to.tex[0];
    }
    this.pass(this.grade, null, { uImage: img });
  }
  reset() {
    this.n = 0;
    this.tile = 0;
    this.row = 0;
    this.col = 0;
    this.shown = false;
  }
  fit() {
    const { w, h } = this.film.info;
    const r = this.c.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const W = Math.max(160, Math.min(1440, Math.round((r.width || 640) * dpr)));
    const H = this.fill && r.height ? Math.round((W * r.height) / r.width) : Math.round((W * h) / w);
    if (this.c.width !== W || this.c.height !== H) {
      this.c.width = W;
      this.c.height = H;
      this.reset();
    }
  }
  kick() {
    if (!this.raf && this.film && !this.dead && this.seen) {
      this.last = 0;
      this.raf = requestAnimationFrame((x) => this.step(x));
    }
  }
  visible(on) {
    this.seen = on;
    if (on) this.kick();
  }
  step(now) {
    this.raf = 0;
    if (this.dead || this.busy || !this.film || !this.seen || this.g.isContextLost()) return;
    const dt = this.last ? now - this.last : 16;
    this.last = now;
    const again = () => {
      this.raf = requestAnimationFrame((x) => this.step(x));
    };
    this.fit();
    const even = (x) => Math.max(16, Math.round(x / 2) * 2);
    const size = (k) => [even(this.c.width * k), even(this.c.height * k)];
    if (this.playing || (this.held && !this.stuck)) {
      if (this.playing) {
        const live = this.src && this.audio.state === 'running';
        this.t = live
          ? Math.min(this.audio.currentTime - this.at0, this.film.info.length)
          : this.t + Math.min(dt, 100) / 1000;
        if (this.t >= this.film.info.length) {
          this.t = 0;
          if (this.src) this.startSound();
        }
      }
      // Keep it smooth: shrink the picture when frames take too long, grow it back when there is room.
      this.slow = this.slow * 0.8 + Math.min(dt, 400) * 0.2;
      const limit = this.weak ? 40 : 24;
      if (this.slow > limit && this.scale > 0.12) {
        this.scale = Math.max(0.12, this.scale * Math.max(0.6, Math.sqrt((limit * 0.75) / this.slow)));
        this.slow = limit * 0.75;
        this.calm = -60;
      } else if (this.slow > 110 && (this.late = (this.late || 0) + 1) > 12 && !this.held) {
        // Even the smallest picture is too much. Show a still instead of freezing the page.
        this.late = 0;
        this.on({ tooSlow: true });
        this.pause();
        return;
      } else if (this.slow < 17.5 && this.scale < 1 && (this.calm = (this.calm || 0) + 1) > 40) {
        this.scale = Math.min(1, this.scale * 1.12);
        this.calm = 0;
      }
      const x = this.target('live', ...size(this.scale));
      this.pass(this.fast, x, {});
      this.show(x);
      this.reset();
      this.on({ t: this.t, live: true });
      again();
      return;
    }
    if (!this.shown) {
      const x = this.target('live', ...size(this.room(90, 0.03)));
      this.pass(this.fast, x, {});
      this.show(x);
      this.shown = true;
      this.n = 0;
      this.tile = 0;
      this.rest = now;
      this.on({ t: this.t, n: 0 });
      again();
      return;
    }
    if (!this.fineOn || this.noFine) {
      if (this.sharpen()) again();
      return;
    }
    if (now - this.rest < 350) {
      again();
      return;
    }
    if (!this.fine) {
      const q = (this.fine = this.build(this.film.shaders.film));
      this.ready(q).then(
        (ok) => (q.ok = ok),
        () => (this.noFine = true),
      );
    }
    const max = Math.max(64, this.film.info.samples * 2);
    if (this.fine.ok && this.n < max) this.refine(size(this.weak ? 0.5 : Math.max(0.7, this.scale)), dt, max);
    if (this.n < max) again();
  }
  // The resting picture again at full size (twice that where it's cheap, which smooths the edges),
  // a strip per frame so that the page never waits for it. False when it's done.
  sharpen() {
    const full = this.cost * this.c.width * this.c.height;
    const k = full < 60 && this.c.width * this.c.height < 1.1e6 ? 2 : 1;
    if (this.row === null || full > 9000) return false;
    const x = this.target('sharp', this.c.width * k, this.c.height * k);
    // Whole rows where they are cheap, small blocks where they aren't.
    const room = Math.max(128, 10 / this.cost);
    const w = room >= x.w * 4 ? x.w : Math.ceil(room / 8),
      h = w === x.w ? Math.floor(room / x.w) : 8;
    this.pass(this.fast, x, {}, {}, [this.col, this.row, w, h]);
    this.col += w;
    if (this.col >= x.w) {
      this.col = 0;
      this.row += h;
    }
    if (this.row < x.h) return true;
    this.row = null;
    this.show(x);
    return false;
  }
  refine([w, h], dt, max) {
    // Work in tiles so that weak graphics chips stay responsive.
    const T = Math.min(48, Math.max(6, Math.ceil(Math.sqrt((this.cost * 3 * w * h) / 30))));
    const set = [this.target('sum0', w, h, 3, true), this.target('sum1', w, h, 3, true)];
    this.per = Math.min(T * T * 2, Math.max(1, (this.per || 1) * (dt > 40 ? 0.6 : dt < 20 ? 1.15 : 1)));
    for (let k = 0; k < Math.round(this.per) && this.n < max; k++) {
      const tw = Math.ceil(w / T),
        th = Math.ceil(h / T);
      const x = this.tile % T,
        y = Math.floor(this.tile / T);
      const from = set[this.n % 2],
        to = set[1 - (this.n % 2)];
      this.pass(this.fine, to, { uA: from.tex[0], uB: from.tex[1], uC: from.tex[2] }, { uSample: this.n }, [
        x * tw,
        y * th,
        tw,
        th,
      ]);
      if (++this.tile < T * T) continue;
      this.tile = 0;
      this.n++;
      // The first few light paths are still grainy; keep the fast picture until there are enough.
      this.on({ t: this.t, n: this.n, max });
      if (this.n < 8 || (this.n % 4 && this.n < max)) continue;
      let a = this.target('clean0', w, h, 1, true),
        b = this.target('clean1', w, h, 1, true);
      this.pass(this.tools.prep, a, { uA: to.tex[0], uC: to.tex[2] }, { uN: this.n });
      for (const gap of [1, 2, 4, 8]) {
        this.pass(this.tools.clean, b, { uA: a.tex[0], uB: to.tex[1] }, { uGap: gap });
        [a, b] = [b, a];
      }
      const done = this.target('done', w, h);
      this.pass(this.tools.remix, done, { uA: a.tex[0], uC: to.tex[2] });
      this.show(done);
    }
  }
  fineLook(on) {
    this.fineOn = on;
    this.reset();
    if (on && this.playing) this.pause();
    else this.kick();
  }
  startSound() {
    this.stopSound();
    if (!this.film.sound) return;
    try {
      this.audio ||= new (window.AudioContext || window.webkitAudioContext)();
      this.audio.resume();
      if (!this.pcm) {
        const s = this.film.sound();
        this.pcm = this.audio.createBuffer(1, Math.max(1, s.length), 48000);
        this.pcm.copyToChannel(s, 0);
      }
      const n = this.audio.createBufferSource();
      n.buffer = this.pcm;
      const v = this.audio.createGain();
      v.gain.value = this.muted ? 0 : 1;
      n.connect(v).connect(this.audio.destination);
      this.vol = v;
      this.at0 = this.audio.currentTime - this.t;
      n.start(0, this.t);
      this.src = n;
    } catch {
      this.src = null;
    }
  }
  stopSound() {
    try {
      this.src?.stop();
    } catch {
      /* already ended */
    }
    this.src = null;
  }
  mute(m) {
    this.muted = m;
    if (this.vol) this.vol.gain.value = m ? 0 : 1;
  }
  play(silent) {
    if (!this.film) return;
    if (this.stuck) return this.on({ tooSlow: true });
    this.playing = true;
    if (this.t >= this.film.info.length - 0.02) this.t = 0;
    if (!silent) this.startSound();
    this.on({ playing: true });
    this.kick();
  }
  pause() {
    this.playing = false;
    this.stopSound();
    this.reset();
    this.on({ playing: false });
    this.kick();
  }
  seek(t) {
    this.t = t;
    this.reset();
    if (this.src) this.startSound();
    this.kick();
  }
  close() {
    this.dead = true;
    this.stopSound();
    cancelAnimationFrame(this.raf);
    this.g?.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
// Drag to turn the camera. Calls `tap` when it was only a click.
export function dragLook(el, p, tap) {
  let at = null,
    far = 0;
  el.style.touchAction = 'pan-y';
  el.addEventListener('pointerdown', (e) => {
    at = [e.clientX, e.clientY];
    far = 0;
    el.setPointerCapture?.(e.pointerId);
  });
  el.addEventListener('pointermove', (e) => {
    if (!at) return;
    const dx = e.clientX - at[0],
      dy = e.clientY - at[1];
    far += Math.abs(dx) + Math.abs(dy);
    if (far < 5) return;
    at = [e.clientX, e.clientY];
    p.look[0] -= dx * 0.007;
    if (p.turn) p.look[0] = Math.max(-p.turn, Math.min(p.turn, p.look[0]));
    if (e.pointerType !== 'touch') p.look[1] = Math.max(-1.5, Math.min(1.5, p.look[1] + dy * 0.006));
    p.held = true;
    p.reset();
    p.kick();
  });
  const end = (e) => {
    if (!at) return;
    at = null;
    p.held = false;
    p.reset();
    p.kick();
    if (far < 5 && e.type === 'pointerup') tap?.();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}
// The player with its buttons, inside any element.
export function filmView(root, film, o = {}) {
  root.innerHTML =
    '<div class="cf"><canvas></canvas><div class="cf-busy" role="status"></div><div class="cf-look"></div><div class="cf-bar"><button class="cf-play" aria-label="Play"><svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor"/></svg></button><input class="cf-seek" type="range" min="0" step="0.01" aria-label="Position"><span class="cf-time"></span><button class="cf-fine" aria-pressed="false">Film quality</button><button class="cf-mute" aria-label="Sound"><svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor"/></svg></button></div></div>';
  const $ = (s) => root.querySelector(s);
  const cv = $('canvas'),
    seek = $('.cf-seek'),
    time = $('.cf-time'),
    busy = $('.cf-busy'),
    look = $('.cf-look'),
    pp = $('.cf-play path'),
    mp = $('.cf-mute path');
  let info = film.info,
    muted = false;
  const icon = (p) => pp.setAttribute('d', p ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M7 4l13 8-13 8z');
  const vol = () =>
    mp.setAttribute(
      'd',
      muted
        ? 'M3 9v6h4l5 5V4L7 9zM16 9l5 6M21 9l-5 6l1 1l5-6zM16 9l1-1 5 6-1 1z'
        : 'M3 9v6h4l5 5V4L7 9zM15 8.5v7a4 4 0 0 0 0-7zM15 4v2.2a6 6 0 0 1 0 11.6V20a8.2 8.2 0 0 0 0-16z',
    );
  let cur = null;
  const p = new FilmPlayer(cv, (s) => {
    if ('busy' in s) {
      busy.textContent = s.busy || '';
      busy.hidden = !s.busy;
    }
    if ('t' in s) {
      seek.value = s.t;
      time.textContent = `${s.t.toFixed(1)}s`;
      look.textContent = s.live
        ? 'Live. Drag to look around'
        : s.n
          ? `Film quality ${Math.min(100, Math.round((s.n / s.max) * 100))}%`
          : '';
    }
    $('.cf-fine').setAttribute('aria-pressed', cur?.fineOn ?? false);
    if ('playing' in s) {
      if (s.playing) p.fineOn = false;
      icon(s.playing);
      $('.cf-play').setAttribute('aria-label', s.playing ? 'Pause' : 'Play');
    }
    o.on?.(s);
  });
  cur = p;
  $('.cf-fine').onclick = () => p.fineLook(!p.fineOn);
  icon(false);
  vol();
  const set = async (f) => {
    film = f;
    info = f.info;
    cv.style.aspectRatio = `${info.w} / ${info.h}`;
    seek.max = info.length;
    $('.cf-mute').hidden = !f.sound;
    if (!p.ok) {
      busy.hidden = false;
      busy.textContent =
        "This device has no WebGL2 graphics, so the film can't be shown live. `ctn film` still renders it to a video.";
      return;
    }
    try {
      await p.load(f);
      // On a weak graphics chip nothing moves until somebody asks for it.
      if (o.play) p.play();
      else if (o.autoplay && !p.playing && !p.weak) p.play(true);
      else if (p.playing) p.stopSound();
      o.play = false;
    } catch (e) {
      busy.hidden = false;
      busy.textContent = e.message;
      o.onError?.(e);
    }
  };
  const flip = () => (p.playing ? p.pause() : p.play());
  $('.cf-play').onclick = flip;
  dragLook(cv, p, flip);
  seek.oninput = () => p.seek(+seek.value);
  $('.cf-mute').onclick = () => {
    muted = !muted;
    vol();
    p.mute(muted);
  };
  const ro = new ResizeObserver(() => p.film && p.kick());
  ro.observe(cv);
  const io = new IntersectionObserver((x) => p.visible(x[x.length - 1].isIntersecting));
  io.observe(cv);
  set(film);
  return {
    player: p,
    set,
    close() {
      ro.disconnect();
      io.disconnect();
      p.close();
    },
  };
}
export const FILM_CSS =
  '.cf{position:relative;background:#0c0b0f;color:#fff;border-radius:inherit;overflow:hidden}.cf canvas{display:block;width:100%;max-height:78vh;object-fit:contain;cursor:grab}.cf canvas:active{cursor:grabbing}.cf-busy{position:absolute;inset:0 0 56px;display:grid;place-items:center;text-align:center;padding:24px;background:#0c0b0fcc;white-space:pre-wrap;overflow:auto}.cf-busy[hidden]{display:none}.cf-look{position:absolute;left:12px;top:12px;padding:3px 10px;border-radius:99px;background:#0009;font-size:13px;pointer-events:none}.cf-look:empty{display:none}.cf-bar{display:flex;align-items:center;gap:8px;padding:6px 10px}.cf-bar button{width:44px;height:44px;border:0;background:none;color:inherit;cursor:pointer;display:grid;place-items:center;border-radius:50%}.cf-bar button:hover{background:#ffffff1f}.cf-bar button[hidden]{display:none}.cf-bar .cf-fine{width:auto;padding:0 12px;border-radius:99px;font:600 14px/1 inherit;font-family:inherit;white-space:nowrap}.cf-bar .cf-fine[aria-pressed=true]{background:#f0b429;color:#33090f}.cf-seek{flex:1;min-width:0;accent-color:#e2334c;height:44px}.cf-time{font-variant-numeric:tabular-nums;min-width:4ch;text-align:right}';
