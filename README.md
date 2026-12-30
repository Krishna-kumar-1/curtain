<div align="center">

<a href="https://krishna-kumar-1.github.io/curtain/"><img src="site/img/premiere-live.webp" width="800" alt="A red velvet curtain opens on golden 3D letters that spell Curtain"></a>

# Curtain

**A small language for programs, apps and 3D films.**

The picture above is 65 lines of Curtain, not a video from another tool.

### [▶ Open the live stage and put your own name on it](https://krishna-kumar-1.github.io/curtain/)

[Try it in your browser](https://krishna-kumar-1.github.io/curtain/#try=jewels) &nbsp;&nbsp;|&nbsp;&nbsp; [Install](#install) &nbsp;&nbsp;|&nbsp;&nbsp; [Learn the language](docs/AI-GUIDE.md) &nbsp;&nbsp;|&nbsp;&nbsp; [Speed](#speed)

</div>

## See it, then change it

Click a picture. Its code opens in your browser, runs on your own graphics card, and changes while you type.

| [<img src="site/img/namaste.webp" width="400" alt="Golden Hindi letters standing in the sea at sunset">](https://krishna-kumar-1.github.io/curtain/#try=namaste) | [<img src="site/img/jewels.webp" width="400" alt="Gold, glass, copper and velvet on black marble">](https://krishna-kumar-1.github.io/curtain/#try=jewels) |
|:--:|:--:|
| **नमस्ते**, golden letters in the sea at dusk | **Jewels**, glass and gold in a photo studio |
| [<img src="site/img/donut.webp" width="400" alt="A pink donut with sprinkles">](https://krishna-kumar-1.github.io/curtain/#try=donut) | [<img src="site/img/opening_night.webp" width="400" alt="A tiny planet with trees, a house and a rocket">](https://krishna-kumar-1.github.io/curtain/#try=opening_night) |
| **Donut**, the first film most people make | **Opening Night**, a tiny planet, with sound |

## A whole 3D film

```rust
use film

film "Hello" { size: 1280x720, fps: 30, length: 6s }

const TITLE = letters("Hello")          // any English or Hindi word

fn camera(t: f32) -> Camera = orbit(at: vec3(0, 0.7, 0), radius: 6, angle: t * 20deg, height: 1)
fn sky(d: vec3, t: f32) -> vec3 = studio(d)

fn world(p: vec3, t: f32) -> Surf =
  text3d(p - vec3(0, 0.7, 0), TITLE).of(gold())
    | sphere(p - vec3(1.8, 0.4, 1.2), 0.4).of(glass())
    | cove(p).of(marble(p, vec3(0.03), vec3(0.6, 0.4, 0.2)))
```

```sh
ctn film hello.ctn                # an MP4, quickly
ctn film hello.ctn --look film    # an MP4 with real light: reflections, glass, soft shadows
```

## What you can make

<details open>
<summary><b>3D films</b></summary>

<br>

Describe what is where, and Curtain draws it. It comes with gold, glass, velvet, wood, marble, water and more, with studio, daylight and night skies, smoke, 3D text, photos, and 3D models from `.glb`, `.obj` and `.stl` files. The same code plays live in a browser and renders to MP4.

</details>

<details>
<summary><b>Apps for phones and computers</b></summary>

<br>

```rust
use app

struct State { count: i32 = 0 }

fn app(mut ui: Ui, mut s: State) {
  ui.title("Counter")
  ui.big("{s.count}")
  if ui.button("Add one") { s.count += 1 }
}
```

`ctn build counter.ctn --target web` makes one HTML file. It opens on Windows, Mac, Linux, Android and iPhone.

[Open this app](https://krishna-kumar-1.github.io/curtain/#try=counter)

</details>

<details>
<summary><b>Fast programs</b></summary>

<br>

```rust
struct Song { name: str, plays: i32 }

fn main() {
  var songs = [Song("Raga", 120), Song("Night drive", 340)]
  songs.sort_key(|s| -s.plays)
  for i, s in songs { print("{i + 1}. {s.name:<12} {s.plays:>5}") }
  print(to_json(songs))
}
```

`ctn songs.ctn` runs it straight away. `ctn build songs.ctn --release` makes a small native program for Windows, Mac or Linux.

[Take the quick tour](https://krishna-kumar-1.github.io/curtain/#try=tour)

</details>

<details>
<summary><b>Things that learn</b></summary>

<br>

`grad` works out how a result changes with its inputs, so a neural network trains in plain Curtain, without a framework.

[Watch one learn a spiral](https://krishna-kumar-1.github.io/curtain/#try=spiral)

</details>

## Mistakes are easy to find

One slip gives one error, in the right place, usually with the correction ready:

```
error [E100] there is no function called `coper`
   --> jewels.ctn:20:51
   |
20 |     | sphere(p - vec3(1.62, 0.44, 0.55), 0.44).of(coper(0.3))
   |                                                   ^^^^^
   help: did you mean `copper`?
```

- `ctn fix` applies the suggestions.
- `ctn impact shop.ctn TAX` lists everything a change to `TAX` would touch.
- `ctn test` runs only the tests your change can reach.

## Made to be written with AI

The [whole language fits on one page](docs/AI-GUIDE.md). Give that page to an assistant and it can write Curtain. `ctn check --json` answers with exact positions and ready-made edits, so the assistant can correct itself.

## Install

You need [Node](https://nodejs.org) 18 or newer. Curtain has no npm dependencies.

```sh
git clone https://github.com/Krishna-kumar-1/curtain
cd curtain
npm link
ctn examples/hello.ctn
```

| To make | Also install |
|---|---|
| Native programs and MP4 films | Clang or GCC, or `pip install ziglang` (easiest on Windows) |
| Programs for another system (`--target windows`, `mac`, `linux-arm`) | `pip install ziglang` |
| MP4 files | [ffmpeg](https://ffmpeg.org) |

<details>
<summary><b>All commands</b></summary>

<br>

| Command | What it does |
|---|---|
| `ctn file.ctn` | Run it now |
| `ctn new night --film` | Start a film (or `--app`) from an example |
| `ctn build file.ctn --release` | Make a fast native program |
| `ctn build app.ctn --target web` | Make one HTML file for every device |
| `ctn film night.ctn --look film` | Render a realistic MP4 |
| `ctn film night.ctn --still 3 --size 1920x1080` | Save the picture at second 3 |
| `ctn check file.ctn --json` | List mistakes for tools and AI |
| `ctn fix file.ctn` | Apply suggested corrections |
| `ctn impact file.ctn cost` | Show who depends on `cost` |
| `ctn rename file.ctn cost price` | Rename everywhere |
| `ctn test` | Run the tests your change can reach |

For VS Code, copy `editors/vscode` into `~/.vscode/extensions/curtain-lang`.

</details>

## Speed

| | Curtain | C | Rust | Go | JavaScript | Python |
|---|---:|---:|---:|---:|---:|---:|
| Function calls: fib(40) | **355 ms** | 426 ms | 361 ms | 557 ms | 1.1 s | 11.3 s |
| Physics: 2 million steps of 5 planets | **135 ms** | 101 ms | 80 ms | 121 ms | 176 ms | 8.7 s |
| Sorting 3 million numbers | **60 ms** | 490 ms | 59 ms | 305 ms | 255 ms | 1.1 s |
| Pictures: 1600×1200 Mandelbrot | **67 ms** | 796 ms | 1.1 s | 864 ms | 911 ms | 26.0 s |

<details>
<summary>How this was measured</summary>

<br>

Best of five runs on 2 cores of an Intel Xeon Processor @ 2.10GHz. C with Clang -O3, rustc 1.100.1, go1.27.5, Node v22.24.0, Python 3.13.18. The Mandelbrot is one simple loop in every language; Curtain's par_map spreads it over both cores and the SIMD lanes by itself, which the others would need extra code or libraries for. Sorting uses the sort that comes with each language. Python ran part of the work and its time is scaled up, except for sorting, where its built-in sort is C. Run them yourself with `node bench/run.mjs`.

</details>

## How it works

```mermaid
flowchart LR
  A[your .ctn file] --> B[checker]
  B --> C[C code] --> D[native program]
  B --> E[WebAssembly] --> F[browser and ctn run]
  B --> G[GPU shader] --> H[live 3D]
  B --> I[SIMD code] --> D
```

Values have one owner, so there is no garbage collector and nothing to free by hand. [Read more, including the limits](docs/HOW-IT-WORKS.md).

## Status

Version 0.2. The language will still change. Don't use it yet for anything that has to be secure or can't fail. [What changed](CHANGELOG.md).

---

<div align="center">

Created by [Krishna Kumar](https://github.com/Krishna-kumar-1). MIT licence. 3D text uses [HarfBuzz](https://harfbuzz.github.io) and the Poppins font.

</div>
