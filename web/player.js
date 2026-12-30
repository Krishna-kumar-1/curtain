// Plays a Curtain film on the graphics card.
// * Playing: the fast look, at whatever resolution this device can keep smooth.
// * Paused: the film look, one more light path per pixel each moment, so the picture keeps getting cleaner.
export class FilmPlayer {
  constructor(canvas, onState) {
    this.c = canvas;
    this.on = onState || (() => {});
    this.t = 0;
    this.playing = false;
    this.scale = 0.6;
    this.slow = 0;
    this.raf = 0;
    this.audio = null;
    this.dead = false;
    this.g = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    this.float = this.g && this.g.getExtension('EXT_color_buffer_float');
    if (this.g) this.g.getExtension('KHR_parallel_shader_compile');
  }
  get ok() {
    return !!this.g && !!this.float;
  }
  build(src) {
    const g = this.g;
    const mk = (k, s) => {
      const x = g.createShader(k);
      g.shaderSource(x, s);
      g.compileShader(x);
      return x;
    };
    const v = mk(
        g.VERTEX_SHADER,
        '#version 300 es\nvoid main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }',
      ),
      f = mk(g.FRAGMENT_SHADER, src);
    const p = g.createProgram();
    g.attachShader(p, v);
    g.attachShader(p, f);
    g.linkProgram(p);
    return { p, f, u: {} };
  }
  async ready(q) {
    const g = this.g,
      par = g.getExtension('KHR_parallel_shader_compile');
    while (par && !g.getProgramParameter(q.p, par.COMPLETION_STATUS_KHR)) {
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
    const my = (this.token = {});
    this.on({ busy: 'Preparing for your graphics card' });
    const pin = (n) => film.shaders.draw.replace('uniform int uMode;', `const int uMode = ${n};`);
    const fast = this.build(pin(0)),
      grade = this.build(film.shaders.grade);
    const ok = (await this.ready(fast)) && (await this.ready(grade));
    if (this.token !== my || !ok) return;
    for (const k of ['fast', 'grade', 'fine']) if (this[k]) this.g.deleteProgram(this[k].p);
    this.fast = fast;
    this.grade = grade;
    this.fine = null;
    this.fineSrc = pin(1);
    this.film = film;
    this.pcm = null;
    this.t = Math.min(this.t, film.info.length);
    this.reset();
    this.on({ busy: null });
    this.kick();
  }
  size(w, h) {
    const g = this.g;
    if (this.w === w && this.h === h && this.tx) return;
    (this.tx || []).forEach((x) => {
      g.deleteTexture(x.t);
      g.deleteFramebuffer(x.f);
    });
    this.w = w;
    this.h = h;
    this.tx = [0, 1].map(() => {
      const t = g.createTexture();
      g.bindTexture(g.TEXTURE_2D, t);
      g.texStorage2D(g.TEXTURE_2D, 1, g.RGBA16F, w, h);
      for (const [k, v] of [
        [g.TEXTURE_MIN_FILTER, g.LINEAR],
        [g.TEXTURE_MAG_FILTER, g.LINEAR],
        [g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE],
        [g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE],
      ])
        g.texParameteri(g.TEXTURE_2D, k, v);
      const f = g.createFramebuffer();
      g.bindFramebuffer(g.FRAMEBUFFER, f);
      g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, t, 0);
      return { t, f };
    });
  }
  reset() {
    this.n = 0;
    this.tile = 0;
    this.shown = false;
  }
  uni(q, n) {
    return (q.u[n] ??= this.g.getUniformLocation(q.p, n));
  }
  draw(q, target, sample, tile) {
    const g = this.g;
    g.bindFramebuffer(g.FRAMEBUFFER, target.f);
    g.viewport(0, 0, this.w, this.h);
    g.useProgram(q.p);
    g.activeTexture(g.TEXTURE0);
    g.bindTexture(g.TEXTURE_2D, this.tx[target === this.tx[0] ? 1 : 0].t);
    g.uniform1i(this.uni(q, 'uPrev'), 0);
    g.uniform2f(this.uni(q, 'uRes'), this.w, this.h);
    g.uniform1f(this.uni(q, 'uTime'), this.t);
    g.uniform1i(this.uni(q, 'uSample'), sample);
    if (tile) {
      g.enable(g.SCISSOR_TEST);
      g.scissor(...tile);
    }
    g.drawArrays(g.TRIANGLES, 0, 3);
    g.disable(g.SCISSOR_TEST);
  }
  show(x) {
    const g = this.g;
    g.bindFramebuffer(g.FRAMEBUFFER, null);
    g.viewport(0, 0, this.c.width, this.c.height);
    g.useProgram(this.grade.p);
    g.activeTexture(g.TEXTURE0);
    g.bindTexture(g.TEXTURE_2D, x.t);
    g.uniform1i(this.uni(this.grade, 'uImage'), 0);
    g.uniform2f(this.uni(this.grade, 'uRes'), this.c.width, this.c.height);
    g.drawArrays(g.TRIANGLES, 0, 3);
  }
  fit() {
    const { w, h } = this.film.info;
    const r = this.c.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.max(160, Math.min(1920, Math.round((r.width || 640) * dpr)));
    const H = Math.round((W * h) / w);
    if (this.c.width !== W || this.c.height !== H) {
      this.c.width = W;
      this.c.height = H;
      this.reset();
    }
  }
  kick() {
    if (!this.raf && this.film && !this.dead) {
      this.last = 0;
      this.raf = requestAnimationFrame((x) => this.step(x));
    }
  }
  step(now) {
    this.raf = 0;
    if (this.dead || !this.film || this.g.isContextLost()) return;
    const dt = this.last ? now - this.last : 16;
    this.last = now;
    this.fit();
    const even = (x) => Math.max(16, Math.round(x / 2) * 2);
    if (this.playing) {
      const live = this.src && this.audio.state === 'running';
      this.t = live
        ? Math.min(this.audio.currentTime - this.at0, this.film.info.length)
        : this.t + Math.min(dt, 100) / 1000;
      if (this.t >= this.film.info.length) {
        this.t = 0;
        if (this.src) this.startSound();
      }
      // Keep it smooth: shrink the picture when frames take too long, grow it back when there is room.
      this.slow = this.slow * 0.85 + dt * 0.15;
      if (this.slow > 26 && this.scale > 0.15) {
        this.scale = Math.max(0.15, this.scale * 0.88);
        this.slow = 18;
      } else if (this.slow < 17.5 && this.scale < 1 && (this.calm = (this.calm || 0) + 1) > 40) {
        this.scale = Math.min(1, this.scale * 1.12);
        this.calm = 0;
      }
      this.size(even(this.c.width * this.scale), even(this.c.height * this.scale));
      this.draw(this.fast, this.tx[0], 0);
      this.show(this.tx[0]);
      this.reset();
      this.on({ t: this.t, res: [this.w, this.h] });
      this.kick();
      return;
    }
    if (!this.shown) {
      this.size(
        even(this.c.width * Math.max(0.5, this.scale)),
        even(this.c.height * Math.max(0.5, this.scale)),
      );
      this.draw(this.fast, this.tx[0], 0);
      this.show(this.tx[0]);
      this.shown = true;
      this.n = 0;
      this.tile = 0;
      this.rest = now;
      this.on({ t: this.t, n: 0 });
      this.kick();
      return;
    }
    if (this.noFine || now - this.rest < 350) {
      if (!this.noFine) this.kick();
      return;
    }
    if (!this.fine) {
      const q = (this.fine = this.build(this.fineSrc));
      q.wait = this.ready(q).then(
        (ok) => {
          q.ok = ok;
        },
        () => {
          this.noFine = true;
        },
      );
    }
    const max = this.film.info.samples * 4;
    if (this.fine.ok && this.n < max) {
      // Work in tiles so that weak graphics chips stay responsive.
      const T = 6;
      this.per = Math.min(T * T * 2, Math.max(1, (this.per || 3) * (dt > 40 ? 0.6 : dt < 20 ? 1.15 : 1)));
      for (let k = 0; k < Math.round(this.per) && this.n < max; k++) {
        const tw = Math.ceil(this.w / T),
          th = Math.ceil(this.h / T);
        const x = this.tile % T,
          y = Math.floor(this.tile / T);
        this.draw(this.fine, this.tx[this.n % 2 ? 0 : 1], this.n, [x * tw, y * th, tw, th]);
        if (++this.tile === T * T) {
          this.tile = 0;
          this.show(this.tx[this.n % 2 ? 0 : 1]);
          this.n++;
          this.on({ t: this.t, n: this.n, max });
        }
      }
    }
    if (this.n < max) this.kick();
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
    if (this.src) {
      try {
        this.src.stop();
      } catch {
        /* already ended */
      }
      this.src = null;
    }
  }
  mute(m) {
    this.muted = m;
    if (this.vol) this.vol.gain.value = m ? 0 : 1;
  }
  play(silent) {
    if (!this.film) return;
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
  }
}
// The player with its buttons, inside any element.
export function filmView(root, film, o = {}) {
  root.innerHTML =
    '<div class="cf"><canvas></canvas><div class="cf-busy" role="status"></div><div class="cf-bar"><button class="cf-play" aria-label="Play"><svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor"/></svg></button><input class="cf-seek" type="range" min="0" step="0.01" aria-label="Position"><span class="cf-time"></span><button class="cf-mute" aria-label="Sound"><svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor"/></svg></button></div></div>';
  const $ = (s) => root.querySelector(s);
  const cv = $('canvas'),
    seek = $('.cf-seek'),
    time = $('.cf-time'),
    busy = $('.cf-busy'),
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
  const p = new FilmPlayer(cv, (s) => {
    if ('busy' in s) {
      busy.textContent = s.busy || '';
      busy.hidden = !s.busy;
    }
    if ('t' in s) {
      seek.value = s.t;
      time.textContent = `${s.t.toFixed(1)}s`;
    }
    if ('playing' in s) {
      icon(s.playing);
      $('.cf-play').setAttribute('aria-label', s.playing ? 'Pause' : 'Play');
    }
    o.on?.(s);
  });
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
      if (o.autoplay && !p.playing) p.play(true);
      else if (p.playing) {
        p.stopSound();
      }
    } catch (e) {
      busy.hidden = false;
      busy.textContent = e.message;
      o.onError?.(e);
    }
  };
  $('.cf-play').onclick = () => (p.playing ? p.pause() : p.play());
  cv.onclick = () => (p.playing ? p.pause() : p.play());
  seek.oninput = () => p.seek(+seek.value);
  $('.cf-mute').onclick = () => {
    muted = !muted;
    vol();
    p.mute(muted);
  };
  const ro = new ResizeObserver(() => p.film && p.kick());
  ro.observe(cv);
  set(film);
  return {
    player: p,
    set,
    close() {
      ro.disconnect();
      p.close();
    },
  };
}
export const FILM_CSS =
  '.cf{position:relative;background:#0c0b0f;color:#fff;border-radius:inherit;overflow:hidden}.cf canvas{display:block;width:100%;max-height:78vh;object-fit:contain;cursor:pointer}.cf-busy{position:absolute;inset:0 0 56px;display:grid;place-items:center;text-align:center;padding:24px;background:#0c0b0fcc;white-space:pre-wrap;overflow:auto}.cf-busy[hidden]{display:none}.cf-bar{display:flex;align-items:center;gap:8px;padding:6px 10px}.cf-bar button{width:44px;height:44px;border:0;background:none;color:inherit;cursor:pointer;display:grid;place-items:center;border-radius:50%}.cf-bar button:hover{background:#ffffff1f}.cf-bar button[hidden]{display:none}.cf-seek{flex:1;min-width:0;accent-color:#e2334c;height:44px}.cf-time{font-variant-numeric:tabular-nums;min-width:4ch;text-align:right}';
