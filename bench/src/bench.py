import sys, time, math
a = sys.argv[1]; t = time.perf_counter(); ms = lambda: (time.perf_counter() - t) * 1e3; SM = 39.47841760435743; DP = 365.24
def fib(n): return n if n < 2 else fib(n - 1) + fib(n - 2)
def advance(v, dt, n):
    for _ in range(n):
        for i in range(5):
            p = v[i]
            for j in range(i + 1, 5):
                q = v[j]; dx = p[0] - q[0]; dy = p[1] - q[1]; dz = p[2] - q[2]; d2 = dx * dx + dy * dy + dz * dz; mag = dt / (d2 * math.sqrt(d2)); mi = p[6] * mag; mj = q[6] * mag
                p[3] -= dx * mj; p[4] -= dy * mj; p[5] -= dz * mj; q[3] += dx * mi; q[4] += dy * mi; q[5] += dz * mi
        for p in v: p[0] += dt * p[3]; p[1] += dt * p[4]; p[2] += dt * p[5]
def mandel(i, w, h):
    cx = (i % w) / w * 3 - 2; cy = (i // w) / h * 2 - 1; x = y = 0.0
    for k in range(500):
        if x * x + y * y > 4: return k
        x, y = x * x - y * y + cx, 2 * x * y + cy
    return 500
# Python is far slower, so it does a tenth (or less) of the work and the time is scaled up.
if a == 'fib': r = fib(33); print(r, ms() * 102334155 / 3524578)
if a == 'nbody':
    b = lambda x, y, z, vx, vy, vz, m: [x, y, z, vx * DP, vy * DP, vz * DP, m * SM]
    v = [b(0, 0, 0, 0, 0, 0, 1), b(4.84143144246472090, -1.16032004402742839, -0.103622044471123109, 0.00166007664274403694, 0.00769901118419740425, -0.0000690460016972063023, 0.000954791938424326609), b(8.34336671824457987, 4.12479856412430479, -0.403523417114321381, -0.00276742510726411831, 0.00499852801234917238, 0.0000230417297573763929, 0.000285885980666130812), b(12.8943695621391310, -15.1111514016986312, -0.223307578892655734, 0.00296460137564761618, 0.00237847173959480950, -0.0000296589568540237556, 0.0000436624404335156298), b(15.3796971148509165, -25.9193146099879641, 0.179258772950371181, 0.00268067772490389322, 0.00162824170038242295, -0.0000951592254519715870, 0.0000515138902046611451)]
    advance(v, 0.01, 100000); print(0, ms() * 20)
if a == 'sort':
    s = 1; x = []
    for _ in range(3000000): s = (s * 1664525 + 1013904223) & 0xffffffff; x.append(s >> 1)
    t = time.perf_counter(); x.sort(); print(x[0] + x[1500000] % 1000, ms())
if a == 'mandel': s = sum(mandel(i, 1600, 1200) for i in range(0, 1600 * 1200, 40)); print(s, ms() * 40)
