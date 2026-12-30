#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <math.h>
#include <time.h>
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e3 + t.tv_nsec * 1e-6; }
static __attribute__((noinline)) int fib(int n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
typedef struct { double x, y, z, vx, vy, vz, m; } B;
static double energy(B* b, int n) { double e = 0; for (int i = 0; i < n; i++) { e += 0.5 * b[i].m * (b[i].vx * b[i].vx + b[i].vy * b[i].vy + b[i].vz * b[i].vz); for (int j = i + 1; j < n; j++) { double dx = b[i].x - b[j].x, dy = b[i].y - b[j].y, dz = b[i].z - b[j].z; e -= b[i].m * b[j].m / sqrt(dx * dx + dy * dy + dz * dz); } } return e; }
static void advance(B* b, int n, double dt) { for (int i = 0; i < n; i++) for (int j = i + 1; j < n; j++) { double dx = b[i].x - b[j].x, dy = b[i].y - b[j].y, dz = b[i].z - b[j].z; double d2 = dx * dx + dy * dy + dz * dz, mag = dt / (d2 * sqrt(d2)); b[i].vx -= dx * b[j].m * mag; b[i].vy -= dy * b[j].m * mag; b[i].vz -= dz * b[j].m * mag; b[j].vx += dx * b[i].m * mag; b[j].vy += dy * b[i].m * mag; b[j].vz += dz * b[i].m * mag; } for (int i = 0; i < n; i++) { b[i].x += dt * b[i].vx; b[i].y += dt * b[i].vy; b[i].z += dt * b[i].vz; } }
#define SM 39.47841760435743
#define DP 365.24
static int cmp(const void* a, const void* b) { int x = *(const int*)a, y = *(const int*)b; return (x > y) - (x < y); }
static int mandel(int i, int w, int h) { float cx = (float)(i % w) / (float)w * 3.0f - 2.0f, cy = (float)(i / w) / (float)h * 2.0f - 1.0f, x = 0, y = 0; for (int k = 0; k < 500; k++) { if (x * x + y * y > 4.0f) return k; float nx = x * x - y * y + cx; y = 2.0f * x * y + cy; x = nx; } return 500; }
int main(int c, char** v) { double t = now();
  if (!strcmp(v[1], "fib")) printf("%d %f\n", fib(40), now() - t);
  if (!strcmp(v[1], "nbody")) { B b[5] = {{0, 0, 0, 0, 0, 0, SM}, {4.84143144246472090, -1.16032004402742839, -0.103622044471123109, 0.00166007664274403694 * DP, 0.00769901118419740425 * DP, -0.0000690460016972063023 * DP, 0.000954791938424326609 * SM}, {8.34336671824457987, 4.12479856412430479, -0.403523417114321381, -0.00276742510726411831 * DP, 0.00499852801234917238 * DP, 0.0000230417297573763929 * DP, 0.000285885980666130812 * SM}, {12.8943695621391310, -15.1111514016986312, -0.223307578892655734, 0.00296460137564761618 * DP, 0.00237847173959480950 * DP, -0.0000296589568540237556 * DP, 0.0000436624404335156298 * SM}, {15.3796971148509165, -25.9193146099879641, 0.179258772950371181, 0.00268067772490389322 * DP, 0.00162824170038242295 * DP, -0.0000951592254519715870 * DP, 0.0000515138902046611451 * SM}}; double p[3] = {0}; for (int i = 0; i < 5; i++) { p[0] += b[i].vx * b[i].m; p[1] += b[i].vy * b[i].m; p[2] += b[i].vz * b[i].m; } b[0].vx = -p[0] / SM; b[0].vy = -p[1] / SM; b[0].vz = -p[2] / SM; int n = c > 9 ? c : 5; for (int i = 0; i < 2000000; i++) advance(b, n, 0.01); printf("%.9f %f\n", energy(b, n), now() - t); }
  if (!strcmp(v[1], "sort")) { int n = 3000000; int* x = malloc(n * 4); uint32_t s = 1; for (int i = 0; i < n; i++) { s = s * 1664525u + 1013904223u; x[i] = (int)(s >> 1); } t = now(); qsort(x, n, 4, cmp); printf("%d %f\n", x[0] + x[1500000] % 1000, now() - t); }
  if (!strcmp(v[1], "mandel")) { int n = 1600 * 1200; int* img = malloc(n * 4); for (int i = 0; i < n; i++) img[i] = mandel(i, 1600, 1200); long s = 0; for (int i = 0; i < n; i++) s += img[i]; printf("%ld %f\n", s, now() - t); }
}
