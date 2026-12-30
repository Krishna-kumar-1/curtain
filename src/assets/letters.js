// Text -> outlines -> a distance field, the form the 3D renderer understands.
// HarfBuzz does the shaping, so joined scripts like Hindi come out right.

// ---- a small binding to the HarfBuzz WebAssembly build ----
let hb = null;
export function setupShaper(mod) {
  if (!hb) start(new WebAssembly.Instance(mod, needs));
}
// Browsers want big modules prepared in the background.
export async function loadShaper(bytes) {
  if (!hb) start((await WebAssembly.instantiate(bytes, needs)).instance);
}
const needs = {
  env: {
    _emscripten_runtime_keepalive_clear() {},
    _abort_js() {
      throw new Error('the text shaper stopped');
    },
    _setitimer_js: () => 0,
    emscripten_resize_heap: (n) => {
      try {
        hb.memory.grow(Math.ceil((n - hb.memory.buffer.byteLength) / 65536));
        return 1;
      } catch {
        return 0;
      }
    },
  },
  wasi_snapshot_preview1: { proc_exit() {} },
};
function start(inst) {
  hb = inst.exports;
  hb._initialize?.();
}
export const shaperReady = () => !!hb;

function shape(bytes, text) {
  const x = hb;
  const put = (b) => {
    const p = x.malloc(b.length || 1);
    new Uint8Array(x.memory.buffer).set(b, p);
    return p;
  };
  const fp = put(bytes);
  const blob = x.hb_blob_create(fp, bytes.length, 2, 0, 0);
  const face = x.hb_face_create(blob, 0);
  const font = x.hb_font_create(face);
  const buf = x.hb_buffer_create();
  const u = new TextEncoder().encode(text);
  const tp = put(u);
  x.hb_buffer_add_utf8(buf, tp, u.length, 0, u.length);
  x.hb_buffer_guess_segment_properties(buf);
  x.hb_shape(font, buf, 0, 0);
  const n = x.hb_buffer_get_length(buf);
  const ip = x.hb_buffer_get_glyph_infos(buf, 0),
    pp = x.hb_buffer_get_glyph_positions(buf, 0);
  const dv = new DataView(x.memory.buffer);
  const out = [];
  for (let i = 0; i < n; i++)
    out.push({
      id: dv.getUint32(ip + i * 20, true),
      at: dv.getUint32(ip + i * 20 + 8, true),
      ax: dv.getInt32(pp + i * 20, true),
      dx: dv.getInt32(pp + i * 20 + 8, true),
      dy: dv.getInt32(pp + i * 20 + 12, true),
    });
  x.hb_buffer_destroy(buf);
  x.hb_font_destroy(font);
  x.hb_face_destroy(face);
  x.hb_blob_destroy(blob);
  x.free(tp);
  x.free(fp);
  return out;
}

// ---- TrueType outlines ----
export function readFont(bytes) {
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (p) => String.fromCharCode(bytes[p], bytes[p + 1], bytes[p + 2], bytes[p + 3]);
  let base = 0;
  if (tag(0) === 'ttcf') base = d.getUint32(12);
  const T = {};
  for (let i = 0, n = d.getUint16(base + 4); i < n; i++) {
    const p = base + 12 + i * 16;
    T[tag(p)] = d.getUint32(p + 8);
  }
  if (!T.glyf || !T.loca) return null;
  const em = d.getUint16(T.head + 18);
  const long = d.getInt16(T.head + 50);
  const count = d.getUint16(T.maxp + 4);
  const at = (i) => T.glyf + (long ? d.getUint32(T.loca + i * 4) : d.getUint16(T.loca + i * 2) * 2);
  const os2 = T['OS/2'];
  const cap = os2 && d.getUint16(os2) >= 2 ? d.getInt16(os2 + 88) : 0;
  const glyph = (id, deep = 0) => {
    if (id >= count || deep > 8) return [];
    let p = at(id);
    if (p === at(id + 1)) return [];
    const nc = d.getInt16(p);
    p += 10;
    if (nc < 0) {
      const out = [];
      for (;;) {
        const fl = d.getUint16(p),
          g = d.getUint16(p + 2);
        p += 4;
        let x, y;
        if (fl & 1) {
          x = d.getInt16(p);
          y = d.getInt16(p + 2);
          p += 4;
        } else {
          x = d.getInt8(p);
          y = d.getInt8(p + 1);
          p += 2;
        }
        const f = () => ((p += 2), d.getInt16(p - 2) / 16384);
        let a = 1,
          b = 0,
          c = 0,
          e = 1;
        if (fl & 8) a = e = f();
        else if (fl & 0x40) {
          a = f();
          e = f();
        } else if (fl & 0x80) {
          a = f();
          b = f();
          c = f();
          e = f();
        }
        if (!(fl & 2)) x = y = 0;
        for (const k of glyph(g, deep + 1))
          out.push(k.map((q) => ({ x: a * q.x + c * q.y + x, y: b * q.x + e * q.y + y, on: q.on })));
        if (!(fl & 0x20)) return out;
      }
    }
    const ends = [];
    for (let i = 0; i < nc; i++, p += 2) ends.push(d.getUint16(p));
    p += 2 + d.getUint16(p);
    const n = ends[nc - 1] + 1;
    const fl = [];
    while (fl.length < n) {
      const f = bytes[p++];
      fl.push(f);
      if (f & 8) for (let r = bytes[p++]; r > 0; r--) fl.push(f);
    }
    const axis = (short, same) => {
      let v = 0;
      return fl.map((f) => {
        if (f & short) v += f & same ? bytes[p++] : -bytes[p++];
        else if (!(f & same)) {
          v += d.getInt16(p);
          p += 2;
        }
        return v;
      });
    };
    const xs = axis(2, 16),
      ys = axis(4, 32);
    let s = 0;
    return ends.map((e) => {
      const c = [];
      for (let i = s; i <= e; i++) c.push({ x: xs[i], y: ys[i], on: fl[i] & 1 });
      s = e + 1;
      return c;
    });
  };
  return { em, cap: cap || em * 0.7, glyph };
}

// Quadratic curves -> short straight pieces.
function flatten(contour, put, step) {
  const pts = [];
  contour.forEach((a, i) => {
    const b = contour[(i + 1) % contour.length];
    pts.push(a);
    if (!a.on && !b.on) pts.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, on: 1 });
  });
  const k = pts.findIndex((q) => q.on);
  if (k < 0) return;
  const r = [...pts.slice(k), ...pts.slice(0, k)];
  const line = (a, b) => {
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
    for (let i = 0; i < n; i++)
      put(
        a.x + ((b.x - a.x) * i) / n,
        a.y + ((b.y - a.y) * i) / n,
        a.x + ((b.x - a.x) * (i + 1)) / n,
        a.y + ((b.y - a.y) * (i + 1)) / n,
      );
  };
  for (let i = 0; i < r.length; i++) {
    const a = r[i],
      b = r[(i + 1) % r.length];
    if (b.on) line(a, b);
    else {
      const c = r[(i + 2) % r.length];
      const n = Math.max(
        3,
        Math.ceil((Math.hypot(b.x - a.x, b.y - a.y) + Math.hypot(c.x - b.x, c.y - b.y)) / step),
      );
      let px = a.x,
        py = a.y;
      for (let j = 1; j <= n; j++) {
        const t = j / n,
          u = 1 - t;
        const x = u * u * a.x + 2 * u * t * b.x + t * t * c.x,
          y = u * u * a.y + 2 * u * t * b.y + t * t * c.y;
        put(px, py, x, y);
        px = x;
        py = y;
      }
      i++;
    }
  }
}

// The finished field: one distance per dot of a grid, in units where a capital letter is 1 tall.
export function letters(bytes, text, { detail = 64, spacing = 0 } = {}) {
  const font = readFont(bytes);
  if (!font) return { error: 'this font has no TrueType outlines', hint: 'use a `.ttf` font file' };
  const U = 1 / font.cap;
  const seg = []; // x1 y1 x2 y2, one row of text after another
  let missing = null;
  const lines = text.split('\n');
  const put = (ox, oy) => (a, b, c, d) => {
    if (a !== c || b !== d) seg.push((a + ox) * U, (b + oy) * U, (c + ox) * U, (d + oy) * U);
  };
  lines.forEach((l, row) => {
    const gs = shape(bytes, l);
    let wide = -spacing * font.cap;
    for (const g of gs) wide += g.ax + spacing * font.cap;
    let x = -wide / 2;
    for (const g of gs) {
      if (!g.id && missing === null)
        missing = [...new TextDecoder().decode(new TextEncoder().encode(l).slice(g.at))][0];
      for (const c of font.glyph(g.id))
        flatten(c, put(x + g.dx, g.dy - row * font.em * 1.35), 0.04 * font.cap);
      x += g.ax + spacing * font.cap;
    }
  });
  if (missing !== null)
    return {
      error: `this font has no letter for \`${missing}\``,
      hint: 'pass a font that has it: `letters("...", font: "my-font.ttf")`',
    };
  if (!seg.length) return { error: 'there is nothing to draw in this text' };
  return field(seg, detail);
}

function field(seg, detail) {
  let n = seg.length / 4;
  let x0 = 1e9,
    y0 = 1e9,
    x1 = -1e9,
    y1 = -1e9;
  for (let i = 0; i < seg.length; i += 2) {
    x0 = Math.min(x0, seg[i]);
    x1 = Math.max(x1, seg[i]);
    y0 = Math.min(y0, seg[i + 1]);
    y1 = Math.max(y1, seg[i + 1]);
  }
  // Centre it, with a little room all around.
  const cx = (x0 + x1) / 2,
    cy = (y0 + y1) / 2,
    room = 6 / detail;
  const w = Math.ceil((x1 - x0 + room * 2) * detail),
    h = Math.ceil((y1 - y0 + room * 2) * detail);
  for (let i = 0; i < seg.length; i += 2) {
    seg[i] = (seg[i] - cx) * detail + w / 2;
    seg[i + 1] = (seg[i + 1] - cy) * detail + h / 2;
  }
  // How many times the outline goes around a point.
  const rows = Array.from({ length: h + 1 }, () => []);
  for (let i = 0; i < n; i++) {
    const a = seg[i * 4 + 1],
      b = seg[i * 4 + 3];
    for (let y = Math.max(0, Math.floor(Math.min(a, b))); y <= Math.min(h, Math.floor(Math.max(a, b))); y++)
      rows[y].push(i);
  }
  const winding = (x, y) => {
    let k = 0;
    for (const i of rows[Math.max(0, Math.min(h, Math.floor(y)))]) {
      const ax = seg[i * 4],
        ay = seg[i * 4 + 1],
        bx = seg[i * 4 + 2],
        by = seg[i * 4 + 3];
      if (ay <= y !== by <= y && x < ax + ((y - ay) / (by - ay)) * (bx - ax)) k += by > ay ? 1 : -1;
    }
    return k;
  };
  // Where letters overlap (Hindi letters share a top line), the hidden edges must go.
  const edge = [];
  for (let i = 0; i < n; i++) {
    const [ax, ay, bx, by] = seg.slice(i * 4, i * 4 + 4);
    const l = Math.hypot(bx - ax, by - ay);
    const nx = (-(by - ay) / l) * 0.02,
      ny = ((bx - ax) / l) * 0.02;
    const mx = (ax + bx) / 2,
      my = (ay + by) / 2;
    if ((winding(mx + nx, my + ny) !== 0) !== (winding(mx - nx, my - ny) !== 0)) edge.push(ax, ay, bx, by);
  }
  n = edge.length / 4;
  const data = new Float32Array(w * h);
  const B = 16;
  const d2 = (px, py, i) => {
    const ax = edge[i * 4],
      ay = edge[i * 4 + 1];
    const bx = edge[i * 4 + 2] - ax,
      by = edge[i * 4 + 3] - ay;
    const t = Math.max(0, Math.min(1, ((px - ax) * bx + (py - ay) * by) / (bx * bx + by * by)));
    const x = px - ax - bx * t,
      y = py - ay - by * t;
    return x * x + y * y;
  };
  for (let ty = 0; ty < h; ty += B)
    for (let tx = 0; tx < w; tx += B) {
      // Only edges that can be nearest somewhere in this block of dots.
      const mx = tx + B / 2,
        my = ty + B / 2;
      const ds = new Float32Array(n);
      let min = 1e9;
      for (let i = 0; i < n; i++) min = Math.min(min, (ds[i] = Math.sqrt(d2(mx, my, i))));
      const near = [];
      for (let i = 0; i < n; i++) if (ds[i] <= min + B * 1.5) near.push(i);
      for (let y = ty; y < Math.min(h, ty + B); y++)
        for (let x = tx; x < Math.min(w, tx + B); x++) {
          let m = 1e18;
          for (const i of near) m = Math.min(m, d2(x + 0.5, y + 0.5, i));
          const v = (Math.sqrt(m) * (winding(x + 0.5, y + 0.5) !== 0 ? -1 : 1)) / detail;
          data[y * w + x] = Math.round(v * 65536) / 65536;
        }
    }
  return { w, h, detail, data };
}
