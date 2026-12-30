package main
import ("fmt"; "math"; "os"; "slices"; "time")
func fib(n int32) int32 { if n < 2 { return n }; return fib(n-1) + fib(n-2) }
type B struct{ x, y, z, vx, vy, vz, m float64 }
const SM = 39.47841760435743
const DP = 365.24
func b(x, y, z, vx, vy, vz, m float64) B { return B{x, y, z, vx * DP, vy * DP, vz * DP, m * SM} }
func energy(b []B) float64 { e := 0.0; for i := range b { e += 0.5 * b[i].m * (b[i].vx*b[i].vx + b[i].vy*b[i].vy + b[i].vz*b[i].vz); for j := i + 1; j < len(b); j++ { dx, dy, dz := b[i].x-b[j].x, b[i].y-b[j].y, b[i].z-b[j].z; e -= b[i].m * b[j].m / math.Sqrt(dx*dx+dy*dy+dz*dz) } }; return e }
func advance(b []B, dt float64) { for i := range b { for j := i + 1; j < len(b); j++ { dx, dy, dz := b[i].x-b[j].x, b[i].y-b[j].y, b[i].z-b[j].z; d2 := dx*dx + dy*dy + dz*dz; mag := dt / (d2 * math.Sqrt(d2)); mi, mj := b[i].m, b[j].m; b[i].vx -= dx * mj * mag; b[i].vy -= dy * mj * mag; b[i].vz -= dz * mj * mag; b[j].vx += dx * mi * mag; b[j].vy += dy * mi * mag; b[j].vz += dz * mi * mag } }; for i := range b { b[i].x += dt * b[i].vx; b[i].y += dt * b[i].vy; b[i].z += dt * b[i].vz } }
func mandel(i, w, h int32) int32 { cx := float32(i%w)/float32(w)*3 - 2; cy := float32(i/w)/float32(h)*2 - 1; var x, y float32; for k := int32(0); k < 500; k++ { if x*x+y*y > 4 { return k }; nx := x*x - y*y + cx; y = 2*x*y + cy; x = nx }; return 500 }
func main() { t := time.Now(); ms := func() float64 { return float64(time.Since(t).Nanoseconds()) / 1e6 }
	switch os.Args[1] {
	case "fib": r := fib(40); fmt.Println(r, ms())
	case "nbody": v := []B{b(0, 0, 0, 0, 0, 0, 1), b(4.84143144246472090, -1.16032004402742839, -0.103622044471123109, 0.00166007664274403694, 0.00769901118419740425, -0.0000690460016972063023, 0.000954791938424326609), b(8.34336671824457987, 4.12479856412430479, -0.403523417114321381, -0.00276742510726411831, 0.00499852801234917238, 0.0000230417297573763929, 0.000285885980666130812), b(12.8943695621391310, -15.1111514016986312, -0.223307578892655734, 0.00296460137564761618, 0.00237847173959480950, -0.0000296589568540237556, 0.0000436624404335156298), b(15.3796971148509165, -25.9193146099879641, 0.179258772950371181, 0.00268067772490389322, 0.00162824170038242295, -0.0000951592254519715870, 0.0000515138902046611451)}; var px, py, pz float64; for _, q := range v { px += q.vx * q.m; py += q.vy * q.m; pz += q.vz * q.m }; v[0].vx = -px / SM; v[0].vy = -py / SM; v[0].vz = -pz / SM; for i := 0; i < 2000000; i++ { advance(v, 0.01) }; fmt.Printf("%.9f %f\n", energy(v), ms())
	case "sort": x := make([]int32, 3000000); s := uint32(1); for i := range x { s = s*1664525 + 1013904223; x[i] = int32(s >> 1) }; t = time.Now(); slices.Sort(x); fmt.Println(x[0]+x[1500000]%1000, ms())
	default: img := make([]int32, 1600*1200); for i := range img { img[i] = mandel(int32(i), 1600, 1200) }; s := int64(0); for _, v := range img { s += int64(v) }; fmt.Println(s, ms()) } }
