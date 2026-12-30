# Curtain

One small compiled language for programs, apps and 3D films.

```curtain
use film

film "Donut" { size: 1280x720, fps: 30, length: 6s }

fn camera(t: f32) -> Camera = orbit(radius: 5.2, angle: t * 60deg, height: 3.0)

fn world(p: vec3, t: f32) -> Surf {
  let dough = torus(p - vec3(0, 0.45, 0), 1.1, 0.5).paint(rgb(0xc98a4b), rough: 0.8)
  let glaze = torus(p - vec3(0, 0.62, 0), 1.1, 0.42).paint(rgb(0xff5fa2), rough: 0.25, coat: 1.0)
  ground(p).paint(rgb(0xf3ead9)) | dough | glaze
}
```

`curtain film donut.curtain` renders that to an MP4. `curtain run donut.curtain` plays it live on the graphics card.

## What it does

- **Fast to use.** `curtain run` compiles and starts a program in about 0.2 seconds.
- **Fast to run.** Programs become native code through C. `par_map` spreads work over every core and SIMD lane by itself.
- **3D from code.** A film is a few functions: `camera`, `world`, and optionally `sky`, `lamp` and `sound`. The same code previews on the GPU and renders to video.
- **Apps for any device.** `--target web` makes one HTML file that runs in any modern browser: Windows, Mac, Linux, Android and iPhone. On a computer, double-click it. For phones, put it on any web host and open the link.
- **Learning built in.** `grad` differentiates ordinary functions, so a neural network trains without a framework.
- **Mistakes are easy to find.** One slip gives one error, at the right spot, often with a fix that `curtain fix` can apply.
- **Changes are easy to follow.** `curtain impact` lists what an edit affects, and `curtain test` runs only the tests it can reach.

## Install

You need [Node](https://nodejs.org) 18 or newer. There is nothing else to download for `curtain run`.

```sh
cd curtain
npm link          # makes the `curtain` command available
curtain run examples/hello.curtain
```

| For | Also install |
|---|---|
| Native programs and films | Clang or GCC, or `pip install ziglang` |
| Programs for another system (`--target windows`, `mac`, `linux-arm`) | `pip install ziglang` |
| MP4 files | ffmpeg |

On Windows, the easiest native setup is `pip install ziglang`. The `editors/vscode` folder is a VS Code extension: copy it into `~/.vscode/extensions/curtain-lang`.

## Commands

```sh
curtain run file.curtain               # run now
curtain build file.curtain --release   # native program
curtain build app.curtain --target web # one HTML file for every device
curtain film night.curtain             # MP4, quick look
curtain film night.curtain --look film # MP4, light bouncing around the scene (slow, better)
curtain film night.curtain --size 1080x1920
curtain check file.curtain --json      # mistakes, for tools and AI
curtain fix file.curtain
curtain impact file.curtain cost       # who depends on `cost`?
curtain test
curtain rename file.curtain cost price
```

## Learn

- [The whole language on one page](docs/AI-GUIDE.md), for people and for AI assistants
- [How the compiler works, and its limits](docs/HOW-IT-WORKS.md)
- `examples/`: a tour, two apps, three films and a neural network

## Speed

| | Curtain | C | Rust | Go | JavaScript | Python |
|---|---:|---:|---:|---:|---:|---:|
| Function calls: fib(40) | 298 ms | 330 ms | 291 ms | 491 ms | 971 ms | 9.4 s |
| Physics: 2 million steps of 5 planets | 113 ms | 72 ms | 68 ms | 89 ms | 150 ms | 7.7 s |
| Sorting 3 million numbers | 292 ms | 404 ms | 50 ms | 262 ms | 213 ms | 1.1 s |
| Pictures: 1600×1200 Mandelbrot | 66 ms | 652 ms | 859 ms | 687 ms | 662 ms | 19.4 s |

Best of five runs on 2 cores of an Intel Xeon Processor @ 2.10GHz. C with Clang -O3, rustc 1.100.1, go1.27.5, Node v22.24.0, Python 3.13.18. The Mandelbrot is one simple loop in every language; Curtain's par_map spreads it over both cores and the SIMD lanes by itself, which the others would need extra code or libraries for. Python ran part of the work and its time is scaled up, except for sorting, where its built-in sort is C. Run them yourself with `node bench/run.mjs`.

## Status

Version 0.1. The language will change. Don't use it yet for anything that has to be secure or can't fail. MIT licence.
