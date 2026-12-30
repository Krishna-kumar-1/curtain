# How Curtain works

This page is for people who want to change the compiler. The language itself is on one page in [AI-GUIDE.md](AI-GUIDE.md).

## The path of a file

| Step | File | What it does |
|---|---|---|
| Lexer | `src/lexer.js` | Text to tokens. Remembers line breaks, since there are no semicolons. |
| Parser | `src/parser.js` | Tokens to a tree. After a mistake it skips one statement and carries on. |
| Checker | `src/check.js` | Names, types, one copy of each generic function per set of types. |
| Lowering | `src/lower.js` | Function bodies to typed IR. Decides who owns every piece of memory. |
| Passes | `src/passes.js` | Turns copies into moves, drops unused functions, builds distance-only versions. |
| Backends | `src/backend_*.js` | C, WebAssembly, SIMD, and shaders for the graphics card. |

The compiler is under 3,000 lines of JavaScript with no dependencies, so it also runs inside a web page. The standard library in `std/` is written in Curtain.

## Memory without a garbage collector

Every value has one owner, and the owner frees it at the end of its block. Assigning copies. Parameters borrow. A `mut` parameter is the only way in while the call runs. There are no references to store, so nothing can point at freed memory and there are no lifetimes to write. When a copy's source is never used again, the compiler moves it instead of copying.

## Where the speed comes from

- Generics and lambdas are compiled away: `xs.map(|x| x * 2)` becomes a plain loop.
- `par_map` splits work over all cores, and `backend_simd.js` turns the body into code that handles 8 or 16 items at once. `if` and loops become masks. When a body can't be handled this way, it runs one item at a time; `--verbose` says why.
- `world(p, t).d` compiles to a version of `world` that only works out the distance.

## Why a change stays local

- No global variables, and every function that changes its argument says `mut`, at both ends.
- `match` must cover every variant, so adding one shows every place that needs a decision.
- The checker records who uses what. `ctn impact` reads that graph, and `ctn test` uses it to skip tests your edit can't reach.

## Tests

`npm test` runs four suites: the language tests (through WebAssembly), 39 common mistakes that must each give exactly the right error, every sample in the docs, and a check that WebAssembly, plain C and SIMD give the same bits.

## Known limits in 0.1

- No packages, no package manager, no debugger, no network or threads beyond `par_map`.
- Structs can't hold functions, and there are no interfaces or traits.
- `grad` doesn't cover vectors, `par_map` or gradients of gradients.
- Films are built from shape functions. Models are turned into a grid of distances, so very fine detail gets softer. There are no rigged characters and no physics engine.
- 3D text uses [HarfBuzz](https://harfbuzz.github.io) to join letters correctly and the Poppins font (SIL Open Font License). Both are in `vendor/`; they are the only code and data here that Curtain didn't write itself.
- Apps run in a browser or as a saved web page. They don't store data between visits, and there is no store-ready iPhone or Android package.
- The Windows and Mac programs are cross-compiled; they have not been run on those systems yet.
- Nothing here has had a security review.
