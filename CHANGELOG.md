# What changed

## 0.2.1

**The website no longer lags**
- The page opens with a short recording instead of live 3D. The graphics card only starts when you write a name, press "Look around in 3D" or play a film.
- Examples show a picture until you press play or change the code.

**Films in the browser**
- The player times one tiny frame first and picks a size this device can manage. It shrinks at once when frames get slow, and stops at a still picture instead of freezing.
- When you pause, the picture is drawn again at full sharpness, a strip at a time.
- Film quality is now a button, so nothing heavy starts by itself.

**The live look**
- About three and a half times less code for the graphics driver to prepare, and cheaper frames.
- Lettering and cloth look cleaner from the side.

## 0.2.0

**3D films**
- A new renderer with real light: glass, water, varnish, velvet, soft shadows, lens blur, glare, and automatic cleaning of grain.
- Ready materials (`gold()`, `glass()`, `marble(p)`, `velvet(c)` and more) and skies (`studio`, `daylight`, `night`, `clouds`).
- 3D text in English and Hindi, photos, and 3D models from `.glb`, `.gltf`, `.obj` and `.stl` files.
- Smoke and fog with `mist`, up to four lamps, titles with `overlay`.
- Films in the browser: drag to look around, and film quality when paused.

**Language**
- Files end in `.ctn`, and the command is `ctn`. Old `.curtain` files still work.
- Grouped values `(a, b)`, `for i in 0..10 step 2`, loops over maps, `value.with(field: x)`.
- `to_json`, `from_json`, dates, and more list and map functions. Sorting numbers is several times faster.

**Website**
- The repository is now also a website: a live stage, an editor and examples. Nothing is built or installed; the page reads the language from this folder.

## 0.1.0

First version: compiler, native, WebAssembly, SIMD and GPU output, films, apps, `grad`, `impact`, `fix` and `rename`.
