// How `letters`, `photo` and `model` find their files when compiling with Node.
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { assetLoader } from './host.js';

const VENDOR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../vendor');
export const nodeAssets = () =>
  assetLoader({
    file: (p, from) => {
      const f = path.isAbsolute(p) ? p : path.resolve(path.dirname(from || '.'), p);
      return fs.existsSync(f) && fs.statSync(f).isFile() ? new Uint8Array(fs.readFileSync(f)) : null;
    },
    vendor: (p) => new Uint8Array(fs.readFileSync(path.join(VENDOR, p))),
    inflate: (b) => zlib.inflateSync(b),
    // JPG, WebP and the rest: ffmpeg already knows them.
    picture: (b) => {
      const o = [
        '-loglevel',
        'error',
        '-i',
        '-',
        '-frames:v',
        '1',
        '-f',
        'image2pipe',
        '-c:v',
        'pam',
        '-pix_fmt',
        'rgba',
        '-',
      ];
      const r = spawnSync('ffmpeg', o, { input: b, maxBuffer: 1 << 30 });
      const m = /^P7\nWIDTH (\d+)\nHEIGHT (\d+)[\s\S]*?ENDHDR\n/.exec(
        r.stdout?.subarray(0, 200).toString('latin1') || '',
      );
      return m && { w: +m[1], h: +m[2], rgba: new Uint8Array(r.stdout.subarray(m[0].length)) };
    },
  });
