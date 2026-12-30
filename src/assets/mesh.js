// 3D model files -> a solid distance field with colour. Reads GLB, glTF, OBJ and STL.
import { photo } from './photo.js';

const text = (b) => new TextDecoder().decode(b);
const unlin = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

// Every reader returns { pos: [9 numbers per triangle], uv: [6 per triangle], mat: [1 per triangle], mats: [{ color, map }] }
function readSTL(b) {
  const pos = [];
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const n = b.length > 84 ? d.getUint32(80, true) : 0;
  if (b.length === 84 + n * 50)
    for (let i = 0; i < n; i++)
      for (let k = 0; k < 9; k++) pos.push(d.getFloat32(84 + i * 50 + 12 + k * 4, true));
  else for (const m of text(b).matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) pos.push(+m[1], +m[2], +m[3]);
  // STL files usually point up along z.
  for (let i = 0; i < pos.length; i += 3) [pos[i + 1], pos[i + 2]] = [pos[i + 2], -pos[i + 1]];
  return { pos, uv: null, mat: null, mats: [{ color: [0.8, 0.8, 0.8] }] };
}
function readOBJ(b, near) {
  const v = [],
    vt = [],
    vc = [],
    pos = [],
    uv = [],
    mat = [],
    col = [],
    mats = [{ color: [0.8, 0.8, 0.8] }],
    names = new Map();
  let cur = 0;
  for (const l of text(b).split('\n')) {
    const w = l.trim().split(/\s+/);
    if (w[0] === 'v') {
      v.push([+w[1], +w[2], +w[3]]);
      vc.push(w.length >= 7 ? [+w[4], +w[5], +w[6]] : null);
    } else if (w[0] === 'vt') vt.push([+w[1], 1 - w[2]]);
    else if (w[0] === 'usemtl') cur = names.get(w.slice(1).join(' ')) ?? 0;
    else if (w[0] === 'mtllib') {
      const m = near?.(l.trim().slice(7).trim());
      let k = null;
      for (const q of m ? text(m).split('\n') : []) {
        const x = q.trim().split(/\s+/);
        if (x[0] === 'newmtl') {
          names.set(x.slice(1).join(' '), mats.length);
          mats.push((k = { color: [0.8, 0.8, 0.8] }));
        } else if (k && x[0] === 'Kd') k.color = [+x[1], +x[2], +x[3]];
        else if (k && x[0] === 'map_Kd') k.map = near?.(q.trim().slice(7).trim());
      }
    } else if (w[0] === 'f') {
      const c = w.slice(1).map((s) => s.split('/').map((n) => +n));
      const at = (i, xs) => xs[i < 0 ? xs.length + i : i - 1];
      for (let i = 1; i + 1 < c.length; i++) {
        for (const q of [c[0], c[i], c[i + 1]]) {
          pos.push(...(at(q[0], v) || [0, 0, 0]));
          uv.push(...((q[1] && at(q[1], vt)) || [0, 0]));
          col.push(...(at(q[0], vc) || [1, 1, 1]));
        }
        mat.push(cur);
      }
    }
  }
  return { pos, uv, col, mat, mats };
}
function readGLTF(b, near) {
  let json,
    bin = null;
  if (text(b.subarray(0, 4)) === 'glTF') {
    const d = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const n = d.getUint32(12, true);
    json = JSON.parse(text(b.subarray(20, 20 + n)));
    if (b.length > 28 + n) bin = b.subarray(28 + n, 28 + n + d.getUint32(20 + n, true));
  } else json = JSON.parse(text(b));
  const uri = (u) =>
    u.startsWith('data:')
      ? Uint8Array.from(atob(u.slice(u.indexOf(',') + 1)), (c) => c.charCodeAt(0))
      : near?.(decodeURIComponent(u));
  const bufs = (json.buffers || []).map((x) => (x.uri ? uri(x.uri) : bin));
  const view = (i) => {
    const v = json.bufferViews[i];
    return {
      b: bufs[v.buffer].subarray(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength),
      stride: v.byteStride,
    };
  };
  const N = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
  const read = (i) => {
    const a = json.accessors[i];
    const n = N[a.type];
    const out = new Float64Array(a.count * n);
    if (a.bufferView === undefined) return { n, out };
    const { b, stride } = view(a.bufferView);
    const d = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const [get, size, max] = {
      5120: [(p) => d.getInt8(p), 1, 127],
      5121: [(p) => d.getUint8(p), 1, 255],
      5122: [(p) => d.getInt16(p, true), 2, 32767],
      5123: [(p) => d.getUint16(p, true), 2, 65535],
      5125: [(p) => d.getUint32(p, true), 4, 1],
      5126: [(p) => d.getFloat32(p, true), 4, 1],
    }[a.componentType];
    const st = stride || size * n;
    for (let k = 0; k < a.count; k++)
      for (let c = 0; c < n; c++)
        out[k * n + c] = get((a.byteOffset || 0) + k * st + c * size) / (a.normalized ? max : 1);
    return { n, out };
  };
  const mats = [
    { color: [0.8, 0.8, 0.8] },
    ...(json.materials || []).map((m) => {
      const p = m.pbrMetallicRoughness || {};
      const t = p.baseColorTexture && json.textures[p.baseColorTexture.index];
      const im = t && json.images[t.source ?? t.extensions?.EXT_texture_webp?.source];
      return {
        color: (p.baseColorFactor || [1, 1, 1]).slice(0, 3).map(unlin),
        map: im && (im.bufferView !== undefined ? view(im.bufferView).b : uri(im.uri)),
      };
    }),
  ];
  const pos = [],
    uv = [],
    col = [],
    mat = [];
  const mul = (a, b) => {
    const r = new Array(16).fill(0);
    for (let i = 0; i < 4; i++)
      for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) r[j * 4 + i] += a[k * 4 + i] * b[j * 4 + k];
    return r;
  };
  const walk = (i, up) => {
    const n = json.nodes[i];
    let m = n.matrix;
    if (!m) {
      const [x, y, z, w] = n.rotation || [0, 0, 0, 1],
        [a, b, c] = n.scale || [1, 1, 1],
        [tx, ty, tz] = n.translation || [0, 0, 0];
      m = [
        (1 - 2 * (y * y + z * z)) * a,
        2 * (x * y + z * w) * a,
        2 * (x * z - y * w) * a,
        0,
        2 * (x * y - z * w) * b,
        (1 - 2 * (x * x + z * z)) * b,
        2 * (y * z + x * w) * b,
        0,
        2 * (x * z + y * w) * c,
        2 * (y * z - x * w) * c,
        (1 - 2 * (x * x + y * y)) * c,
        0,
        tx,
        ty,
        tz,
        1,
      ];
    }
    m = mul(up, m);
    for (const p of n.mesh === undefined ? [] : json.meshes[n.mesh].primitives) {
      if ((p.mode ?? 4) !== 4 || p.attributes.POSITION === undefined) continue;
      const P = read(p.attributes.POSITION).out;
      const U = p.attributes.TEXCOORD_0 === undefined ? null : read(p.attributes.TEXCOORD_0).out;
      const C = p.attributes.COLOR_0 === undefined ? null : read(p.attributes.COLOR_0);
      const I =
        p.indices === undefined ? Array.from({ length: P.length / 3 }, (_, k) => k) : read(p.indices).out;
      for (let k = 0; k + 2 < I.length; k += 3) {
        for (let c = 0; c < 3; c++) {
          const v = I[k + c];
          const [x, y, z] = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
          pos.push(
            m[0] * x + m[4] * y + m[8] * z + m[12],
            m[1] * x + m[5] * y + m[9] * z + m[13],
            m[2] * x + m[6] * y + m[10] * z + m[14],
          );
          uv.push(U ? U[v * 2] : 0, U ? U[v * 2 + 1] : 0);
          for (let q = 0; q < 3; q++) col.push(C ? unlin(C.out[v * C.n + q]) : 1);
        }
        mat.push((p.material ?? -1) + 1);
      }
    }
    for (const c of n.children || []) walk(c, m);
  };
  const id = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const sc = json.scenes?.[json.scene ?? 0];
  for (const i of sc ? sc.nodes : (json.nodes || []).map((_, i) => i)) walk(i, id);
  return { pos, uv, col, mat, mats };
}

export function model(bytes, name, { detail = 96 } = {}, host) {
  const ext = name.toLowerCase().replace(/^.*\./, '');
  let m;
  try {
    m =
      ext === 'stl'
        ? readSTL(bytes)
        : ext === 'obj'
          ? readOBJ(bytes, host.near)
          : ext === 'glb' || ext === 'gltf'
            ? readGLTF(bytes, host.near)
            : null;
  } catch (e) {
    return { error: `this model can't be read (${e.message})` };
  }
  if (!m)
    return { error: `\`.${ext}\` models aren't supported`, hint: 'use a .glb, .gltf, .obj or .stl file' };
  if (!m.pos.length) return { error: 'there are no triangles in this model' };
  return solid(m, detail, host);
}

function solid(m, detail, host) {
  const P = Float64Array.from(m.pos),
    n = P.length / 9;
  const lo = [1e30, 1e30, 1e30],
    hi = [-1e30, -1e30, -1e30];
  for (let i = 0; i < P.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], P[i]);
    hi[i % 3] = Math.max(hi[i % 3], P[i]);
  }
  const span = Math.max(...hi.map((h, i) => h - lo[i])) || 1;
  // The longest side becomes 1, and the middle becomes the origin.
  const room = 3;
  const cell = 1 / (detail - room * 2);
  const dim = hi.map((h, i) => Math.max(8, Math.ceil((h - lo[i]) / span / cell) + room * 2));
  for (let i = 0; i < P.length; i++)
    P[i] = (P[i] - (lo[i % 3] + hi[i % 3]) / 2) / span / cell + dim[i % 3] / 2;
  const [W, H, D] = dim,
    all = W * H * D;
  const dist = new Float32Array(all).fill(1e9),
    near = new Int32Array(all).fill(-1);
  const q = [0, 0, 0];
  // Squared distance from a point to triangle t; leaves the weights of the nearest spot in q.
  const tri = (x, y, z, t) => {
    const o = t * 9;
    const ax = P[o],
      ay = P[o + 1],
      az = P[o + 2];
    const e1x = P[o + 3] - ax,
      e1y = P[o + 4] - ay,
      e1z = P[o + 5] - az;
    const e2x = P[o + 6] - ax,
      e2y = P[o + 7] - ay,
      e2z = P[o + 8] - az;
    const px = x - ax,
      py = y - ay,
      pz = z - az;
    const a = e1x * e1x + e1y * e1y + e1z * e1z,
      b = e1x * e2x + e1y * e2y + e1z * e2z,
      c = e2x * e2x + e2y * e2y + e2z * e2z;
    const d = e1x * px + e1y * py + e1z * pz,
      e = e2x * px + e2y * py + e2z * pz;
    const det = a * c - b * b;
    let u = c * d - b * e,
      v = a * e - b * d;
    if (det > 1e-20 && u >= 0 && v >= 0 && u + v <= det) {
      u /= det;
      v /= det;
    } else {
      let best = 1e30,
        bu = 0,
        bv = 0;
      const edge = (s, su, sv, ou, ov) => {
        const w = Math.max(0, Math.min(1, s));
        const uu = ou + su * w,
          vv = ov + sv * w;
        const dx = e1x * uu + e2x * vv - px,
          dy = e1y * uu + e2y * vv - py,
          dz = e1z * uu + e2z * vv - pz;
        const r = dx * dx + dy * dy + dz * dz;
        if (r < best) {
          best = r;
          bu = uu;
          bv = vv;
        }
      };
      edge(a > 0 ? d / a : 0, 1, 0, 0, 0);
      edge(c > 0 ? e / c : 0, 0, 1, 0, 0);
      const l = a - 2 * b + c;
      edge(l > 0 ? (e - d + a - b) / l : 0, -1, 1, 1, 0);
      u = bu;
      v = bv;
    }
    q[0] = 1 - u - v;
    q[1] = u;
    q[2] = v;
    const dx = e1x * u + e2x * v - px,
      dy = e1y * u + e2y * v - py,
      dz = e1z * u + e2z * v - pz;
    return dx * dx + dy * dy + dz * dz;
  };
  const at = (x, y, z) => (z * H + y) * W + x;
  const turn = [new Uint8Array(all), new Uint8Array(all), new Uint8Array(all)];
  for (let t = 0; t < n; t++) {
    const o = t * 9;
    const r = [0, 1, 2].map((k) => [
      Math.min(P[o + k], P[o + 3 + k], P[o + 6 + k]),
      Math.max(P[o + k], P[o + 3 + k], P[o + 6 + k]),
    ]);
    const [x0, x1] = [Math.max(0, Math.floor(r[0][0] - 1.5)), Math.min(W - 1, Math.ceil(r[0][1] + 0.5))];
    const [y0, y1] = [Math.max(0, Math.floor(r[1][0] - 1.5)), Math.min(H - 1, Math.ceil(r[1][1] + 0.5))];
    const [z0, z1] = [Math.max(0, Math.floor(r[2][0] - 1.5)), Math.min(D - 1, Math.ceil(r[2][1] + 0.5))];
    for (let z = z0; z <= z1; z++)
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const i = at(x, y, z),
            d = tri(x + 0.5, y + 0.5, z + 0.5, t);
          if (d < dist[i]) {
            dist[i] = d;
            near[i] = t;
          }
        }
    // Where straight lines through the grid cross this triangle: an odd count means inside.
    for (let k = 0; k < 3; k++) {
      const a = (k + 1) % 3,
        b = (k + 2) % 3;
      const ax = P[o + a],
        ay = P[o + b],
        bx = P[o + 3 + a],
        by = P[o + 3 + b],
        cx = P[o + 6 + a],
        cy = P[o + 6 + b];
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(area) < 1e-14) continue;
      const J = 1.0e-5; // nudge the lines off the exact middle, where many models have edges
      for (
        let j = Math.max(0, Math.ceil(r[b][0] - 0.5 - J));
        j <= Math.min(dim[b] - 1, r[b][1] - 0.5 - J);
        j++
      )
        for (
          let i = Math.max(0, Math.ceil(r[a][0] - 0.5 - J * 2));
          i <= Math.min(dim[a] - 1, r[a][1] - 0.5 - J * 2);
          i++
        ) {
          const x = i + 0.5 + J * 2,
            y = j + 0.5 + J;
          const u = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / area,
            v = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / area;
          if (u < 0 || v < 0 || u + v > 1) continue;
          const s = Math.max(
            0,
            Math.ceil(P[o + k] + u * (P[o + 3 + k] - P[o + k]) + v * (P[o + 6 + k] - P[o + k]) - 0.5),
          );
          if (s >= dim[k]) continue;
          const c = [0, 0, 0];
          c[k] = s;
          c[a] = i;
          c[b] = j;
          turn[k][at(c[0], c[1], c[2])] ^= 1;
        }
    }
  }
  // Spread the nearest triangle outwards from the surface.
  for (let pass = 0; pass < 8; pass++) {
    const sx = pass & 1 ? -1 : 1,
      sy = pass & 2 ? -1 : 1,
      sz = pass & 4 ? -1 : 1;
    for (let zi = 0; zi < D; zi++)
      for (let yi = 0; yi < H; yi++)
        for (let xi = 0; xi < W; xi++) {
          const x = sx > 0 ? xi : W - 1 - xi,
            y = sy > 0 ? yi : H - 1 - yi,
            z = sz > 0 ? zi : D - 1 - zi;
          const i = at(x, y, z);
          for (const [a, b, c] of [
            [x - sx, y, z],
            [x, y - sy, z],
            [x, y, z - sz],
          ]) {
            if (a < 0 || b < 0 || c < 0 || a >= W || b >= H || c >= D) continue;
            const t = near[at(a, b, c)];
            if (t < 0 || t === near[i]) continue;
            const d = tri(x + 0.5, y + 0.5, z + 0.5, t);
            if (d < dist[i]) {
              dist[i] = d;
              near[i] = t;
            }
          }
        }
  }
  // Two of the three directions must agree, so small holes in a model do no harm.
  const vote = new Uint8Array(all);
  const step = [1, W, W * H];
  for (let k = 0; k < 3; k++) {
    const a = (k + 1) % 3,
      b = (k + 2) % 3;
    for (let j = 0; j < dim[b]; j++)
      for (let i = 0; i < dim[a]; i++) {
        let p = i * step[a] + j * step[b],
          on = 0;
        for (let s = 0; s < dim[k]; s++, p += step[k]) {
          on ^= turn[k][p];
          vote[p] += on;
        }
      }
  }
  // Colour comes from the nearest spot on the surface.
  const maps = m.mats.map((x) => (x.map ? photo(x.map, { size: 2048 }, host) : null));
  const paint = new Uint32Array(all),
    data = new Float32Array(all);
  for (let z = 0; z < D; z++)
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = at(x, y, z),
          t = near[i];
        const d = Math.sqrt(dist[i]);
        data[i] = Math.round((vote[i] >= 2 ? -d : d) * cell * 65536) / 65536;
        if (d > 2.5) continue;
        tri(x + 0.5, y + 0.5, z + 0.5, t);
        const mt = m.mat ? m.mat[t] : 0;
        let c = m.mats[mt].color.slice();
        const mix = (xs, k, w) =>
          q[0] * xs[t * 3 * w + k] + q[1] * xs[t * 3 * w + w + k] + q[2] * xs[t * 3 * w + 2 * w + k];
        if (m.col) c = c.map((v, k) => v * mix(m.col, k, 3));
        const im = maps[mt];
        if (im && !im.error && m.uv) {
          const u = mix(m.uv, 0, 2),
            v = mix(m.uv, 1, 2);
          const px =
            im.data[
              Math.min(im.h - 1, Math.floor((v - Math.floor(v)) * im.h)) * im.w +
                Math.min(im.w - 1, Math.floor((u - Math.floor(u)) * im.w))
            ];
          c = c.map((v, k) => (v * ((px >>> (k * 8)) & 255)) / 255);
        }
        const b = (v) => Math.max(0, Math.min(255, Math.round(v * 255)));
        paint[i] = (b(c[0]) | (b(c[1]) << 8) | (b(c[2]) << 16) | 0xff000000) >>> 0;
      }
  return { w: W, h: H, d: D, cell, data, paint, triangles: n };
}
