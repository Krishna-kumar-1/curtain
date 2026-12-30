# What changed

## 0.2.0

**3D films**
- A new renderer with real light: glass, water, varnish, velvet, soft shadows, lens blur, glare, and automatic cleaning of grain.
- Ready materials (`gold()`, `glass()`, `marble(p)`, `velvet(c)` and more) and skies (`studio`, `daylight`, `night`, `clouds`).
- 3D text in English and Hindi, photos, and 3D models from `.glb`, `.gltf`, `.obj` and `.stl` files.
- Smoke and fog with `mist`, up to four lamps, titles with `overlay`.
- Films in the browser: drag to look around, pause for film quality.

**Language**
- Files end in `.ctn`, and the command is `ctn`. Old `.curtain` files still work.
- Grouped values `(a, b)`, `for i in 0..10 step 2`, loops over maps, `value.with(field: x)`.
- `to_json`, `from_json`, dates, and more list and map functions. Sorting numbers is several times faster.

**Website**
- The repository is now also a website: a live stage, an editor and examples. Nothing is built or installed; the page reads the language from this folder.

## 0.1.0

First version: compiler, native, WebAssembly, SIMD and GPU output, films, apps, `grad`, `impact`, `fix` and `rename`.
