// Tiny DOM helpers, icons, sheets and toasts.
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const P = {
  wallet: '<path d="M19 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
  send: '<path d="M7 17 17 7"/><path d="M7 7h10v10"/>',
  recv: '<path d="M17 7 7 17"/><path d="M17 17H7V7"/>',
  mint: '<path d="M3 21h18"/><path d="M5 21V10l7-5 7 5v11"/><path d="M9 21v-6h6v6"/>',
  play: '<polygon points="7 4 20 12 7 20 7 4"/>',
  scan: '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M7 12h10"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  atom: '<circle cx="12" cy="12" r="1.6"/><ellipse cx="12" cy="12" rx="10" ry="4"/><ellipse cx="12" cy="12" rx="10" ry="4" transform="rotate(60 12 12)"/><ellipse cx="12" cy="12" rx="10" ry="4" transform="rotate(120 12 12)"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  out: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
  plane: '<path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"/>',
  warn: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  nfc: '<path d="M6 8.3a5 5 0 0 1 0 7.4"/><path d="M9.5 5.5a9 9 0 0 1 0 13"/><path d="M13 3a13 13 0 0 1 0 18"/><rect x="16" y="5" width="5" height="14" rx="1.5"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/>',
};
export function icon(name, cls = '') {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', '18');
  s.setAttribute('height', '18');
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '2');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  if (cls) s.setAttribute('class', cls);
  s.innerHTML = P[name] || '';
  return s;
}

export const LOGO = `<svg viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#f4b728"/><path d="M10 10h12l-12 12h12" stroke="#15120a" stroke-width="3.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M16 6.5v3M16 22.5v3" stroke="#15120a" stroke-width="3.2" stroke-linecap="round"/></svg>`;

let toastTimer;
export function toast(msg, bad = false) {
  document.querySelector('.toast')?.remove();
  const t = h('div', { class: 'toast' + (bad ? ' bad' : '') }, msg);
  document.body.append(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), 3200);
}

// Bottom sheet. Returns { el, close }. onClose runs cleanup (camera, timers).
export function sheet(title, build, onClose) {
  const cleanups = [];
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    cleanups.forEach((f) => {
      try {
        f();
      } catch {
        /* ignore */
      }
    });
    onClose?.();
    bg.remove();
  };
  const body = h('div');
  const bg = h('div', { class: 'sheet-bg', onclick: (e) => e.target === bg && close() },
    h('div', { class: 'sheet' },
      h('div', { class: 'hd' }, h('h2', {}, title), h('button', { class: 'btn ghost', onclick: close, 'aria-label': 'Close' }, icon('x'))),
      body));
  document.body.append(bg);
  const ctx = { close, body, onCleanup: (f) => cleanups.push(f), setTitle: (t) => (bg.querySelector('h2').textContent = t) };
  build(ctx);
  return ctx;
}

export async function copyText(t) {
  try {
    await navigator.clipboard.writeText(t);
    toast('Copied');
  } catch {
    const ta = h('textarea', { class: 'in' });
    ta.value = t;
    document.body.append(ta);
    ta.select();
    try {
      document.execCommand('copy');
      toast('Copied');
    } catch {
      toast('Copy failed', true);
    }
    ta.remove();
  }
}
