const a = process.argv[2];
let t = performance.now();
const ms = () => performance.now() - t;
const SM = 39.47841760435743,
  DP = 365.24;
function fib(n) {
  return n < 2 ? n : fib(n - 1) + fib(n - 2);
}
const b = (x, y, z, vx, vy, vz, m) => ({ x, y, z, vx: vx * DP, vy: vy * DP, vz: vz * DP, m: m * SM });
function energy(b) {
  let e = 0;
  for (let i = 0; i < b.length; i++) {
    e += 0.5 * b[i].m * (b[i].vx * b[i].vx + b[i].vy * b[i].vy + b[i].vz * b[i].vz);
    for (let j = i + 1; j < b.length; j++) {
      const dx = b[i].x - b[j].x,
        dy = b[i].y - b[j].y,
        dz = b[i].z - b[j].z;
      e -= (b[i].m * b[j].m) / Math.sqrt(dx * dx + dy * dy + dz * dz);
    }
  }
  return e;
}
function advance(v, dt) {
  const n = v.length;
  for (let i = 0; i < n; i++) {
    const p = v[i];
    for (let j = i + 1; j < n; j++) {
      const q = v[j];
      const dx = p.x - q.x,
        dy = p.y - q.y,
        dz = p.z - q.z;
      const d2 = dx * dx + dy * dy + dz * dz,
        mag = dt / (d2 * Math.sqrt(d2));
      p.vx -= dx * q.m * mag;
      p.vy -= dy * q.m * mag;
      p.vz -= dz * q.m * mag;
      q.vx += dx * p.m * mag;
      q.vy += dy * p.m * mag;
      q.vz += dz * p.m * mag;
    }
  }
  for (const p of v) {
    p.x += dt * p.vx;
    p.y += dt * p.vy;
    p.z += dt * p.vz;
  }
}
function mandel(i, w, h) {
  const cx = ((i % w) / w) * 3 - 2,
    cy = (((i / w) | 0) / h) * 2 - 1;
  let x = 0,
    y = 0;
  for (let k = 0; k < 500; k++) {
    if (x * x + y * y > 4) return k;
    const nx = x * x - y * y + cx;
    y = 2 * x * y + cy;
    x = nx;
  }
  return 500;
}
if (a === 'fib') console.log(fib(40), ms());
if (a === 'nbody') {
  const v = [
    b(0, 0, 0, 0, 0, 0, 1),
    b(
      4.8414314424647209,
      -1.16032004402742839,
      -0.103622044471123109,
      0.00166007664274403694,
      0.00769901118419740425,
      -0.0000690460016972063023,
      0.000954791938424326609,
    ),
    b(
      8.34336671824457987,
      4.12479856412430479,
      -0.403523417114321381,
      -0.00276742510726411831,
      0.00499852801234917238,
      0.0000230417297573763929,
      0.000285885980666130812,
    ),
    b(
      12.894369562139131,
      -15.1111514016986312,
      -0.223307578892655734,
      0.00296460137564761618,
      0.0023784717395948095,
      -0.0000296589568540237556,
      0.0000436624404335156298,
    ),
    b(
      15.3796971148509165,
      -25.9193146099879641,
      0.179258772950371181,
      0.00268067772490389322,
      0.00162824170038242295,
      -0.000095159225451971587,
      0.0000515138902046611451,
    ),
  ];
  let px = 0,
    py = 0,
    pz = 0;
  for (const q of v) {
    px += q.vx * q.m;
    py += q.vy * q.m;
    pz += q.vz * q.m;
  }
  v[0].vx = -px / SM;
  v[0].vy = -py / SM;
  v[0].vz = -pz / SM;
  for (let i = 0; i < 2000000; i++) advance(v, 0.01);
  console.log(energy(v).toFixed(9), ms());
}
if (a === 'sort') {
  const x = new Int32Array(3000000);
  let s = 1;
  for (let i = 0; i < x.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    x[i] = s >>> 1;
  }
  t = performance.now();
  x.sort();
  console.log(x[0] + (x[1500000] % 1000), ms());
}
if (a === 'mandel') {
  const img = new Int32Array(1600 * 1200);
  for (let i = 0; i < img.length; i++) img[i] = mandel(i, 1600, 1200);
  let s = 0;
  for (const v of img) s += v;
  console.log(s, ms());
}
