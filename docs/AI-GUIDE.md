# Curtain on one page

This page is the whole language. Give it to an AI assistant (or read it yourself) and it can write correct Curtain. Every sample here is compiled by the test suite.

Curtain is a small compiled language. One file becomes a native program, a web app, or a 3D film. Files end in `.ctn`.

## Rules that differ from other languages

- `let` never changes, `var` can. Every variable starts with a value. No `null`, no global variables.
- No semicolons. One statement per line. A line may not start with `-` to continue the line above.
- The last expression of a block is its value. `if` and `match` are expressions. There is no `c ? a : b`.
- Numbers never convert silently. Write `f32(i)`, `i32(x)`. Literals adapt: `2 * x` works for an f32 `x`.
- Defaults: whole literals are `i32`, decimals are `f32`. Others: `i64 u8 u32 u64 f64 bool str vec2 vec3 vec4`.
- Assigning or storing copies the value. Two variables never share data. There are no pointers or references.
- A function that changes its argument says `mut`, and so does the call: `grow(mut list)`. With a dot, `list.push(1)`, no `mut` is needed.
- `x.f(y)` is the same as `f(x, y)` for every function. Fields have no brackets, functions always do: `p.name`, `xs.len()`.
- Structs are built like calls: `Point(x: 1.0, y: 2.0)`. Arguments may be named; parameters and fields may have defaults.
- Text uses double quotes with values inside braces: `"hi {name}, {total:.2}"`. Formats: `:.2` decimals, `:>8` or `:<8` width, `:>8.2` both. A plain brace is `\{`.
- `and`, `or`, `not` are `&&`, `||`, `!`. There is no `++`, use `+= 1`.
- Whole-number overflow, bad indexes and division by zero stop the program with the line and the call trace.

## The language

```curtain
const LIMIT = 100
const COLORS = ["red", "green"]

struct Player { name: str, health: i32 = 100, items: [str] = [] }

enum Shape { Circle(f32), Rect(f32, f32), Empty }

fn area(s: Shape) -> f32 = match s {
  Circle(r) => PI * r * r
  Rect(w, h) => w * h
  Empty => 0.0
}

fn hurt(mut p: Player, amount: i32) {
  p.health = max(0, p.health - amount)
}

// A type ending in ? may be missing: Some(value) or None.
fn first_even(xs: [i32]) -> i32? {
  for x in xs { if x % 2 == 0 { return Some(x) } }
  None
}

// Result<T> is Ok(value) or Err("message"). `?` passes a failure on to the caller.
fn read_age(s: str) -> Result<i32> {
  match parse_int(s) {
    Some(n) => Ok(n)
    None => Err("not a number: {s}")
  }
}
fn next_age(s: str) -> Result<i32> {
  let age = read_age(s)?
  Ok(age + 1)
}

fn biggest<T>(xs: [T], start: T) -> T {
  var best = start
  for x in xs { if best < x { best = x } }
  best
}

op +(a: Player, b: Player) -> Player = Player("{a.name}+{b.name}", a.health + b.health)

fn main() {
  var p = Player("Asha")
  hurt(mut p, 30)
  p.items.push("map")
  print(p.name, p.health, p)

  for i in 0..3 { print(i) }          // 0 1 2
  for i in 1..=3 { print(i) }         // 1 2 3
  for i, item in p.items { print("{i}: {item}") }
  var n = 10
  while n > 0 { n -= 3 }

  let grade = if p.health > 50 { "good" } else { "low" }
  let word = match n {
    0 => "zero"
    1 | 2 => "small"
    k if k < 0 => "negative"
    _ => "big"
  }
  print(grade, word, first_even([1, 4]) ?? -1, area(Circle(2.0)))

  let xs = [3, 1, 2]
  let doubled = xs.filter(|x| x > 1).map(|x| x * 2)
  var ages: Map<str, i32> = Map()
  ages.set("asha", 31)
  let none: [f32] = []
  print(doubled, xs.sorted(), ages.get("asha") ?? 0, none.len(), biggest(xs, 0))
}

test "hurt never goes below zero" {
  var p = Player("Test")
  hurt(mut p, 500)
  assert p.health == 0
}
```

Values can travel in groups, loops can step, and one call copies a value with changes:

```curtain
struct Point { x: f32 = 0, y: f32 = 0 }

fn ends(xs: [i32]) -> (i32, i32) = (xs[0], xs[xs.len() - 1])

fn main() {
  let (low, high) = ends([1, 5, 9])
  let pair = ("a", 1)
  print(low, high, pair.0, pair.1)
  for i in 0..10 step 2 { print(i) }
  var count: Map<str, i32> = Map()
  for w in "to be or not to be".words() { count.change(w, 0, |mut n| n += 1) }
  for word, n in count { print(word, n) }
  print(Point(1, 2).with(y: 9))

  let saved = to_json(Point(3, 4))                 // {"x":3.0,"y":4.0}
  let back = from_json(saved) ?? Point()           // or: let p: Point = from_json(text)?
  print(back.x, today().iso())
}
```

## Always available

- Output and input: `print(a, b)` adds spaces and a new line, `write(s)` doesn't, `eprint`, `panic(msg)`, `read_line() -> str?`, `args() -> [str]`, `read_file(path) -> str?`, `write_file(path, text) -> bool`, `now() -> f64` seconds.
- Lists: `len push pop insert(at, v) remove(at) swap(i, j) clear first last get(i) is_empty contains index_of map filter reduce(start, f) each any all find sort sorted sort_by(|a, b| a < b) reversed sum max_of min_of copy sort_key(|x| x.age) group_by(key) unique zip chunks(n) flat_map count max_by min_by update(|mut x| ...)`, slices `xs[1..3]`, `xs[2..]`, joins `a + b`, `xs += ys`. Make: `fill(n, value)`, `range(n)`. `pop first last get find max_of min_of` return optional values.
- Text: `len chars words lines split(sep) join(sep) trim upper lower contains find replace(a, b) starts_with ends_with repeat(n) parse_int parse_float bytes`, `s[0..3]`, `str(x)`, `text(bytes)`. `s[i]` is a byte; compare it with `'a'`.
- Optional: `o ?? fallback`, `o.is_some()`, `o.is_none()`, `o.unwrap()`, `match`.
- Map<K, V>: `set get(k) has delete keys values len change(key, start, |mut v| ...)`. JSON: `to_json(anything)`, `from_json(text)`. Dates: `today()`, `date_of(seconds)`, `d.iso()`, `d.long_date()`, `d.clock_time()`. Random: `var r = Rng(seed)`, `r.float()`, `r.between(a, b)`, `r.below(n)`, `r.normal()`.
- Maths: `sin cos tan asin acos atan atan2 exp log log2 pow sqrt abs min max floor ceil round fract mod sign clamp mix step smoothstep tanh PI TAU`. Units: `90deg`, `250ms`, `2s`, `440hz`.
- Vectors: `vec3(1, 2, 3)`, `vec3(0)`, `.x .y .z .xy .zyx`, `+ - * /`, `dot cross length distance normalize reflect refract`. `rotate(vec2, angle)`.
- Speed: `par_map(n, |i| value)` fills a list using every core and SIMD lane. The body may read outside values but only returns its own.

## Films: `use film`

A film is a few functions. Shapes are distances: `sphere(p, 1.0)` tells how far point `p` is from the ball. To move a shape, subtract its position from `p`. Y is up, the ground is usually `y = 0`, and the camera looks from +z.

```curtain
use film

film "Bouncing ball" { size: 1280x720, fps: 30, length: 6s }

fn camera(t: f32) -> Camera = orbit(at: vec3(0, 1, 0), radius: 6.0, angle: t * 20deg, height: 1.5)

fn world(p: vec3, t: f32) -> Surf {
  let y = 0.6 + abs(sin(t * 3.0)) * 1.4
  let ball = sphere(p - vec3(0, y, 0), 0.6).paint(rgb(0xe2334c), rough: 0.2, coat: 1.0)
  let post = cylinder(p - vec3(1.8, 0.75, 0), 0.25, 0.75).paint(rgb(0xd9a441), metal: 1.0, rough: 0.3)
  let floor = ground(p).paint(rgb(0xe8dcc8))
  floor | ball | post
}

fn sound(t: f32) -> f32 = pluck(fract(t / 1.0472), 0.0, note(60.0)) * 0.4
```

- Required: `film "Title" { size: 1280x720, fps: 30, length: 6s }`, `camera(t) -> Camera`, `world(p, t) -> Surf`. Optional: `sky(dir, t) -> vec3`, `backdrop(dir, t) -> vec3`, `haze(t) -> f32`, `sun(t) -> Sun`, `lamp(t) -> Lamp` or `lamps(t) -> Lamps` (up to four), `mist(p, t) -> Mist` for smoke, fog and fire, `sound(t) -> f32` between -1 and 1, `overlay(color, at, t) -> vec3` for titles on top of the picture.
- `Camera(from, at, lens: 40deg, focus: 0, blur: 0)`, or `orbit(at, radius, angle, height, lens, blur)`. `Sun(dir, color, soft)`. `Lamp(at, color, size)`.
- Shapes, giving f32: `sphere(p, r)`, `box(p, half_size, round)`, `torus(p, ring, tube)`, `capsule(p, a, b, r)`, `limb(p, a, b, r1, r2)`, `cylinder(p, r, half_height, round)`, `cone(p, r, height)`, `ellipsoid(p, radii)`, `ground(p, height)`.
- `shape.paint(color, rough: 0.6, metal: 0, glow: 0, coat: 0)` gives a Surf. Colours: `rgb(0xff8800)`, `rainbow(x)`, or a vec3. `glow: 5` makes it shine.
- Realistic materials: `shape.of(gold())`. There are `gold silver copper chrome iron glass(tint) water() diamond() plastic(c) rubber(c) porcelain(c) car_paint(c) velvet(c) cloth(c) neon(c, power) wood(p) marble(p, base, vein) concrete(p) asphalt(p, wet)`. Your own: `Mat(color, rough, metal, glow, coat, clear, bend, fuzz)`, where `clear: 1` is see-through.
- Realistic light, inside your own `sky`: `studio(dir)` for products, `daylight(dir, sun)` with `sunlight(dir)` for outdoors, `night(dir)`, `clouds(behind, dir, sun, t)`, `kelvin(3200)` for lamp colours. `cove(p)` is a studio floor that curves up into a wall.
- 3D text, pictures and models are made once at the top level: `const TITLE = letters("नमस्ते")` then `text3d(p, TITLE, depth: 0.3)`; `const WALL = photo("wall.jpg")` then `WALL.at(p.xy)`; `const FOX = model("fox.glb")` then `model3d(p, FOX, size: 2)`. A capital letter is 1 tall.
- For the most realistic picture render with `ctn film file --look film`. Good film: few objects, one strong light, `blur: 0.03` on the camera, colours below 0.8.
- Combine Surfs: `a | b` both, `a - distance` cut a hole, `a & distance` keep the overlap, `a.blend(b, 0.2)` melt together. For plain distances use `min`, `max(a, -hole)`, `blend(a, b, k)`.
- Move space: `spin_x(p, angle)`, `spin_y`, `spin_z`, `mirror_x(p)`, `tile(p.x, every)` with `tile_id`, `ring(p, count)` for copies in a circle.
- Texture: `noise(p)`, `fbm(p)`, `rand(x)`. Timing: `during(t, 1.0, 2.5)` goes 0 to 1 smoothly, `ease`, `ease_in`, `ease_out`, `bounce`.
- Sound: `tone(t, hz)`, `note(69.0)` is 440 Hz, `pluck(t, start, hz)`, `hiss(t)`.
- `world` runs on the graphics card, so inside it use numbers, vectors, structs, `if`, loops and constant lists only: no text, no growing lists, no recursion, no `print`.
- If a bent or noisy shape shows holes, multiply its distance by 0.7.

## Apps: `use app`

`app` describes the whole screen from the state. It runs again after every tap. Every field of `State` needs a default value.

```curtain
use app

struct State { names: [str] = [], draft: str = "", dark: bool = false, size: f32 = 5, kind: i32 = 0 }

fn app(mut ui: Ui, mut s: State) {
  ui.title("Guests")
  let _changed = ui.input("Name", mut s.draft)
  if ui.button("Add") && !s.draft.is_empty() {
    s.names.push(s.draft)
    s.draft = ""
  }
  ui.card()
  for name in s.names { ui.label(name) }
  ui.end()
  ui.note("{s.names.len()} coming")
}
```

- Show: `title heading label note big progress(0..1) bars([names], [values]) divider view3d()`. `view3d()` shows the `world` of a file that also has `use film`.
- Touch: `button(text) -> bool`, `input(name, mut str)`, `slider(name, mut f32, low, high)`, `toggle(name, mut bool)`, `choice(name, [options], mut i32)`. The last four return true when changed; ignore that with `let _x = ...`.
- Layout: `ui.row()` or `ui.card()`, then `ui.end()`. Time: `ui.every(1.0)` runs `app` every second, `ui.clock` is seconds since opening.

## Learning: `use ai`

`grad(f, x, ...)` runs `f` and also finds how its result changes with `x`. `x` may be an f32, a list, or a struct of them. `f` is a named function that returns f32.

```curtain
use ai

struct Net { a: Dense, b: Dense }

fn predict(net: Net, x: [f32]) -> f32 = net.b.run(tanh(net.a.run(x)))[0]

fn loss(net: Net, xs: [[f32]], ys: [f32]) -> f32 {
  var total: f32 = 0.0
  for i, x in xs {
    let miss = predict(net, x) - ys[i]
    total += miss * miss
  }
  total / f32(xs.len())
}

fn main() {
  var r = Rng(1)
  var net = Net(dense(mut r, 2, 8), dense(mut r, 8, 1))
  var opt = adam(net)
  let xs = [[0.0, 0.0], [0.0, 1.0], [1.0, 0.0], [1.0, 1.0]]
  let ys = [0.0, 1.0, 1.0, 0.0]
  for _ in 0..500 {
    let g = grad(loss, net, xs, ys)
    opt.step(mut net, g.d, 0.05)
  }
  print("loss {loss(net, xs, ys):.4}")
}
```

Also: `descend(mut x, g.d, rate)`, `softmax`, `cross_entropy(scores, answer)`, `mse`, `relu`, `sigmoid`, `tanh`. Vectors and `par_map` don't work inside `grad` yet.

## Tools

`ctn check file --json` gives `{ok, errors: [{code, message, line, col, hint, fix}]}`. `fix` holds an exact edit: replace the characters from `pos` to `end` with `text`. Then `ctn run`, `ctn test`, `ctn film`, `ctn build --target web`. Before changing a shared function, `ctn impact file name --json` lists everything that depends on it.
