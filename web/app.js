// Shows a Curtain app. The program sends the list of things on screen; this
// keeps the page in step with it and reports taps and typing back.
export function appView(root, run, views = {}) {
  root.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'ca';
  root.append(box);
  let timer = 0,
    gap = 0,
    dead = false;
  const t0 = performance.now();
  const el = (t, c) => {
    const e = document.createElement(t);
    if (c) e.className = c;
    return e;
  };
  const field = (tag) => {
    const l = el('label', 'ca-field'),
      s = el('span'),
      i = el(tag);
    l.append(s, i);
    l.s = s;
    l.i = i;
    return l;
  };
  const KIND = {
    title: { make: () => el('h1'), set: (e, a) => txt(e, a) },
    heading: { make: () => el('h2'), set: (e, a) => txt(e, a) },
    label: { make: () => el('p'), set: (e, a) => txt(e, a) },
    note: { make: () => el('p', 'ca-note'), set: (e, a) => txt(e, a) },
    big: { make: () => el('div', 'ca-big'), set: (e, a) => txt(e, a) },
    divider: { make: () => el('hr'), set() {} },
    button: {
      make: (id) => {
        const b = el('button');
        b.type = 'button';
        b.onclick = () => go(b.id_, '');
        return b;
      },
      set: (e, a) => txt(e, a),
    },
    input: {
      make: () => {
        const l = field('input');
        l.i.oninput = () => go(l.id_, l.i.value);
        return l;
      },
      set: (e, a, b) => {
        txt(e.s, a);
        if (e.i.value !== b) e.i.value = b;
      },
    },
    slider: {
      make: () => {
        const l = field('input');
        l.i.type = 'range';
        l.i.step = 'any';
        l.i.oninput = () => go(l.id_, String(+(+l.i.value).toPrecision(5)));
        return l;
      },
      set: (e, a, b, c) => {
        const [lo, hi] = c.split('\x1d');
        e.i.min = lo;
        e.i.max = hi;
        txt(e.s, `${a}: ${+(+b).toFixed(2)}`);
        if (document.activeElement !== e.i || +e.i.value !== +b) e.i.value = b;
      },
    },
    toggle: {
      make: () => {
        const l = field('input');
        l.classList.add('ca-toggle');
        l.i.type = 'checkbox';
        l.i.onchange = () => go(l.id_, l.i.checked ? '1' : '0');
        return l;
      },
      set: (e, a, b) => {
        txt(e.s, a);
        e.i.checked = b === '1';
      },
    },
    choice: {
      make: () => {
        const l = field('select');
        l.i.onchange = () => go(l.id_, l.i.value);
        return l;
      },
      set: (e, a, b, c) => {
        txt(e.s, a);
        if (e.opts !== c) {
          e.opts = c;
          e.i.replaceChildren(
            ...c.split('\x1d').map((x, k) => {
              const o = el('option');
              o.value = k;
              o.textContent = x;
              return o;
            }),
          );
        }
        e.i.value = b;
      },
    },
    progress: {
      make: () => {
        const p = el('progress');
        p.max = 1;
        return p;
      },
      set: (e, a) => {
        e.value = +a;
      },
    },
    bars: {
      make: () => el('div', 'ca-bars'),
      set: (e, a, b) => {
        if (e.k === a + b) return;
        e.k = a + b;
        const v = b ? b.split('\x1d').map(Number) : [],
          n = a.split('\x1d'),
          top = Math.max(1e-9, ...v.map(Math.abs));
        e.replaceChildren(
          ...v.map((x, i) => {
            const r = el('div'),
              s = el('span'),
              t = el('i'),
              u = el('b');
            s.textContent = n[i] ?? '';
            t.style.width = `${(Math.abs(x) / top) * 100}%`;
            u.textContent = +x.toFixed(2);
            const h = el('em');
            h.append(t);
            r.append(s, h, u);
            return r;
          }),
        );
      },
    },
    view3d: {
      make: () => {
        const d = el('div', 'ca-view');
        views.film?.(d);
        return d;
      },
      set() {},
    },
    row: { make: () => el('div', 'ca-row'), set() {}, open: 1 },
    card: { make: () => el('section', 'ca-card'), set() {}, open: 1 },
  };
  const txt = (e, s) => {
    if (e.textContent !== s) e.textContent = s;
  };
  const paint = (out) => {
    const stack = [{ p: box, i: 0 }];
    const trim = (f) => {
      while (f.p.childNodes.length > f.i) f.p.lastChild.remove();
    };
    let want = 0;
    for (const line of out.split('\x1e')) {
      if (!line) continue;
      const [k, id, a, b, c] = line.split('\x1f');
      if (k === 'every') {
        want = +a;
        continue;
      }
      const top = stack[stack.length - 1];
      if (k === 'end') {
        if (stack.length > 1) {
          trim(top);
          stack.pop();
        }
        continue;
      }
      const K = KIND[k];
      let e = top.p.childNodes[top.i];
      if (!e || e.k_ !== k) {
        const n = K.make();
        n.k_ = k;
        if (e) top.p.insertBefore(n, e);
        else top.p.append(n);
        e = n;
      }
      e.id_ = id;
      top.i++;
      K.set(e, a, b, c);
      if (K.open) stack.push({ p: e, i: 0 });
    }
    while (stack.length) trim(stack.pop());
    if (want !== gap) {
      clearInterval(timer);
      gap = want;
      if (gap) timer = setInterval(() => go(-1, ''), Math.max(16, gap * 1000));
    }
  };
  const clock = () => ((performance.now() - t0) / 1000).toFixed(3);
  const go = (id, v) => {
    if (dead) return;
    try {
      if (+id >= 0) run([String(id), v, clock()]);
      paint(run(['-1', '', clock()]));
    } catch (e) {
      dead = true;
      clearInterval(timer);
      views.onError ? views.onError(e) : (box.textContent = e.message);
    }
  };
  go(-1, '');
  return {
    close() {
      dead = true;
      clearInterval(timer);
    },
  };
}
export const APP_CSS =
  '.ca{display:flex;flex-direction:column;gap:14px;max-width:640px;margin:0 auto;padding:24px 18px;font:17px/1.5 system-ui,sans-serif;color:CanvasText}.ca h1{font-size:32px;line-height:1.15;margin:0;letter-spacing:-.02em}.ca h2{font-size:21px;margin:8px 0 0}.ca p{margin:0}.ca-note{opacity:.7;font-size:15px}.ca-big{font-size:56px;font-weight:700;line-height:1.1;font-variant-numeric:tabular-nums}.ca hr{width:100%;border:0;border-top:1px solid #8886}.ca button{font:inherit;font-weight:600;min-height:46px;padding:0 20px;border:0;border-radius:12px;background:#c4243c;color:#fff;cursor:pointer}.ca button:hover{background:#a81c32}.ca button:active{transform:translateY(1px)}.ca :focus-visible{outline:3px solid #3d7bff;outline-offset:2px}.ca-field{display:flex;flex-direction:column;gap:6px}.ca-field input:not([type=checkbox]):not([type=range]),.ca-field select{font:inherit;min-height:46px;padding:0 12px;border:1.5px solid #8889;border-radius:12px;background:Field;color:FieldText;width:100%}.ca-field input[type=range]{height:36px;accent-color:#c4243c;width:100%}.ca-toggle{flex-direction:row-reverse;justify-content:flex-end;align-items:center;min-height:44px;gap:12px;cursor:pointer}.ca-toggle input{width:24px;height:24px;accent-color:#c4243c}.ca-row{display:flex;flex-wrap:wrap;gap:10px;align-items:center}.ca-row>*{flex:0 1 auto}.ca-row>.ca-field{flex:1 1 160px}.ca-card{display:flex;flex-direction:column;gap:12px;padding:18px;border-radius:18px;background:#8881}.ca progress{width:100%;height:14px;accent-color:#c4243c}.ca-bars{display:grid;gap:8px}.ca-bars>div{display:grid;grid-template-columns:minmax(60px,26%) 1fr auto;gap:10px;align-items:center}.ca-bars em{height:22px;border-radius:7px;background:#8882;overflow:hidden}.ca-bars i{display:block;height:100%;background:#c4243c;border-radius:7px}.ca-view{border-radius:18px;overflow:hidden}';
