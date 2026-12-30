// Pictures for textures and skies. PNG and HDR are read here; other formats go to the host
// (`ffmpeg` on the command line, the browser itself on a web page).

export function readPNG(b, inflate) {
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 8,
    w = 0,
    h = 0,
    depth = 8,
    kind = 0,
    lace = 0,
    pal = null,
    clear = null;
  const parts = [];
  while (p < b.length) {
    const n = d.getUint32(p),
      t = String.fromCharCode(...b.subarray(p + 4, p + 8));
    const c = b.subarray(p + 8, p + 8 + n);
    if (t === 'IHDR') {
      w = d.getUint32(p + 8);
      h = d.getUint32(p + 12);
      [depth, kind, , , lace] = b.subarray(p + 16, p + 21);
    } else if (t === 'PLTE') pal = c;
    else if (t === 'tRNS') clear = c;
    else if (t === 'IDAT') parts.push(c);
    else if (t === 'IEND') break;
    p += 12 + n;
  }
  if (lace || depth < 8) return null; // rare; let the host decode it
  const all = new Uint8Array(parts.reduce((s, x) => s + x.length, 0));
  let o = 0;
  for (const x of parts) {
    all.set(x, o);
    o += x.length;
  }
  const raw = inflate(all);
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[kind],
    by = depth / 8,
    bpp = ch * by,
    row = w * bpp;
  const px = new Uint8Array(row * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (row + 1)],
      s = y * (row + 1) + 1,
      q = y * row;
    for (let x = 0; x < row; x++) {
      const a = x >= bpp ? px[q + x - bpp] : 0,
        u = y ? px[q + x - row] : 0,
        c = x >= bpp && y ? px[q + x - row - bpp] : 0;
      let v = raw[s + x];
      if (f === 1) v += a;
      else if (f === 2) v += u;
      else if (f === 3) v += (a + u) >> 1;
      else if (f === 4) {
        const e = a + u - c,
          pa = Math.abs(e - a),
          pb = Math.abs(e - u),
          pc = Math.abs(e - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? u : c;
      }
      px[q + x] = v;
    }
  }
  const out = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const g = (k) => px[(i * ch + k) * by];
    if (kind === 3) {
      const c = g(0);
      out.set(
        [pal[c * 3], pal[c * 3 + 1], pal[c * 3 + 2], clear && c < clear.length ? clear[c] : 255],
        i * 4,
      );
    } else if (kind === 0) out.set([g(0), g(0), g(0), 255], i * 4);
    else if (kind === 4) out.set([g(0), g(0), g(0), g(1)], i * 4);
    else out.set([g(0), g(1), g(2), kind === 6 ? g(3) : 255], i * 4);
  }
  return { w, h, rgba: out };
}

// Radiance .hdr: light brighter than white, for realistic skies.
function readHDR(b) {
  let p = 0;
  const line = () => {
    let s = '';
    while (b[p] !== 10) s += String.fromCharCode(b[p++]);
    p++;
    return s;
  };
  while (line() !== '');
  const m = /-Y (\d+) \+X (\d+)/.exec(line());
  if (!m) return null;
  const h = +m[1],
    w = +m[2];
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const q = y * w * 4;
    if (b[p] === 2 && b[p + 1] === 2 && (b[p + 2] << 8) + b[p + 3] === w) {
      p += 4;
      for (let c = 0; c < 4; c++)
        for (let x = 0; x < w;) {
          let n = b[p++];
          if (n > 128) {
            const v = b[p++];
            for (n -= 128; n > 0; n--) px[q + x++ * 4 + c] = v;
          } else for (; n > 0; n--) px[q + x++ * 4 + c] = b[p++];
        }
    } else {
      px.set(b.subarray(p, p + w * 4), q);
      p += w * 4;
    }
  }
  return { w, h, rgbe: px };
}

const lin = Float32Array.from({ length: 256 }, (_, i) =>
  i <= 10 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4,
);
const srgb = (v) => Math.round((v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055) * 255);

// host.picture(bytes) -> { w, h, rgba } for anything that isn't PNG or HDR
export function photo(bytes, { size = 1024 } = {}, host) {
  let img;
  if (bytes[0] === 0x23 && bytes[1] === 0x3f) img = readHDR(bytes);
  else if (bytes[0] === 0x89 && host.inflate) img = readPNG(bytes, host.inflate);
  img ||= host.picture?.(bytes);
  if (!img) return { error: "this picture can't be read", hint: 'use a PNG, JPG, WebP or HDR file' };
  const hdr = !!img.rgbe,
    src = img.rgbe || img.rgba;
  const k = Math.min(1, size / Math.max(img.w, img.h));
  const w = Math.max(1, Math.round(img.w * k)),
    h = Math.max(1, Math.round(img.h * k));
  const data = new Uint32Array(w * h);
  const get = hdr
    ? (i, o) => {
        const e = src[i + 3] ? 2 ** (src[i + 3] - 136) : 0;
        o[0] += src[i] * e;
        o[1] += src[i + 1] * e;
        o[2] += src[i + 2] * e;
      }
    : (i, o) => {
        o[0] += lin[src[i]];
        o[1] += lin[src[i + 1]];
        o[2] += lin[src[i + 2]];
        o[3] += src[i + 3];
      };
  const o = [0, 0, 0, 0];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const xa = Math.floor(x / k),
        ya = Math.floor(y / k);
      const xb = Math.max(xa + 1, Math.min(img.w, Math.floor((x + 1) / k))),
        yb = Math.max(ya + 1, Math.min(img.h, Math.floor((y + 1) / k)));
      o.fill(0);
      for (let j = ya; j < yb; j++) for (let i = xa; i < xb; i++) get((j * img.w + i) * 4, o);
      const n = (xb - xa) * (yb - ya);
      const [r, g, b, a] = o.map((v) => v / n);
      if (hdr) {
        const m = Math.max(r, g, b);
        const e = m > 1e-32 ? Math.ceil(Math.log2(m) + 1e-9) : -128;
        const f = m > 1e-32 ? 256 / 2 ** e : 0;
        const q = (v) => Math.min(255, Math.floor(v * f));
        data[y * w + x] = (q(r) | (q(g) << 8) | (q(b) << 16) | ((e + 128) << 24)) >>> 0;
      } else data[y * w + x] = (srgb(r) | (srgb(g) << 8) | (srgb(b) << 16) | (Math.round(a) << 24)) >>> 0;
    }
  return { w, h, hdr, data };
}
