// Finds and prepares the files behind `letters`, `photo` and `model`. The command line and
// the playground each pass in how to read files; everything else is shared.
import { letters, setupShaper, shaperReady } from './letters.js';
import { photo } from './photo.js';
import { model } from './mesh.js';

// env: { file(path, from) -> bytes | null, vendor(path) -> bytes, picture(bytes) -> { w, h, rgba } | null, inflate(bytes) }
export function assetLoader(env) {
  const made = new Map();
  return (kind, what, from) => {
    const key = JSON.stringify([kind, what, from]);
    if (!made.has(key)) made.set(key, make(kind, what, from));
    return made.get(key);
  };
  function make(kind, what, from) {
    if (kind === 'letters') {
      if (!shaperReady()) setupShaper(new WebAssembly.Module(env.vendor('harfbuzz/harfbuzz.wasm')));
      const f = what.font || 'bold';
      const own = f === 'bold' && 'Poppins-Bold.ttf';
      const bytes = own ? env.vendor('fonts/' + own) : env.file(f, from);
      if (!bytes)
        return { error: `there is no font file \`${f}\``, hint: 'leave `font` out to use the built-in one' };
      return letters(bytes, what.of, what);
    }
    const bytes = env.file(what.of, from);
    if (!bytes)
      return {
        error: `there is no file \`${what.of}\``,
        hint: 'file names are relative to this source file',
      };
    const host = { ...env, near: (p) => env.file(p, resolve(what.of, from)) };
    return kind === 'photo' ? photo(bytes, what, host) : model(bytes, what.of, what, host);
  }
}
// A file next to another one.
const resolve = (p, from) => (/^([/\\\\]|\w:)/.test(p) ? p : (from || '').replace(/[^/\\]*$/, '') + p);
