// Runs a compiled program away from the page, so an endless loop can be stopped.
import { load, Panic } from '../src/wasm_host.js';
let buf = '',
  last = 0;
const flush = () => {
  if (buf) {
    postMessage({ out: buf });
    buf = '';
  }
  last = performance.now();
};
onmessage = ({ data: d }) => {
  const t = performance.now();
  let size = 0;
  try {
    const i = load(new WebAssembly.Module(d.bytes), d.locs, {
      print: (s) => {
        size += s.length;
        if (size > 2e6) throw new Panic('stopped after two million characters of output', null, []);
        buf += s;
        if (buf.length > 4000 || performance.now() - last > 60) flush();
      },
      bytes: (b) => {
        buf += `[${b.length} bytes]`;
      },
      args: [],
      line: () => null,
    });
    i.exports.init();
    for (const r of d.run) i.exports[r]();
    flush();
    postMessage({ done: performance.now() - t });
  } catch (e) {
    flush();
    postMessage({
      fail:
        e instanceof Panic
          ? e.message
          : /call stack/i.test(e.message)
            ? 'a function called itself too many times'
            : e.message,
      at: e.at,
      trace: e.trace || [],
    });
  }
};
