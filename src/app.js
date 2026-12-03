import { Mint, Wallet, toUnits, fmt, short } from './core.js';
import { isAddress } from './crypto.js';
import { encodePayload, decodePayload, toFrames, FrameCollector } from './codec.js';
import { drawQR, AnimatedQR, Scanner } from './qr.js';
import { h, icon, LOGO, toast, sheet, copyText } from './ui.js';
import { renderDemo } from './demo.js';

// ---------- storage ----------
const store = {
  get(k) {
    try {
      return JSON.parse(localStorage.getItem(k));
    } catch {
      return null;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      /* private mode or full: keep in memory */
    }
  },
  del(k) {
    try {
      localStorage.removeItem(k);
    } catch {
      /* ignore */
    }
  },
};
let wallet = store.get('qz.wallet') ? new Wallet(store.get('qz.wallet')) : Wallet.create();
let mint = store.get('qz.mint') ? new Mint(store.get('qz.mint')) : null;
const save = () => {
  store.set('qz.wallet', wallet.toJSON());
  if (mint) store.set('qz.mint', mint.toJSON());
};
save();
const localMintServesWallet = () => mint && wallet.mint && wallet.mint.id === mint.id;

// ---------- shell ----------
const root = document.getElementById('app');
const tabsEl = document.getElementById('tabs');
const TABS = [
  ['wallet', 'Wallet', 'wallet'],
  ['pay', 'Pay', 'send'],
  ['receive', 'Receive', 'recv'],
  ['mint', 'Mint', 'mint'],
  ['demo', 'Demo', 'play'],
];
let view = location.hash.slice(1) || 'wallet';
if (!TABS.some((t) => t[0] === view)) view = 'wallet';
let viewCleanup = [];

function go(v) {
  view = v;
  history.replaceState(null, '', '#' + v);
  render();
}
function render() {
  viewCleanup.forEach((f) => f());
  viewCleanup = [];
  root.className = 'app' + (view === 'demo' ? ' wide' : '');
  root.replaceChildren(header(), ...(VIEWS[view]() || []));
  tabsEl.replaceChildren(...TABS.map(([id, label, ic]) => h('button', { class: view === id ? 'on' : '', onclick: () => go(id) }, icon(ic), label)));
  window.scrollTo(0, 0);
}
function header() {
  const net = navigator.onLine ? h('span', { class: 'chip' }, h('i', { class: 'dot' }), 'Online') : h('span', { class: 'chip ok' }, icon('plane'), 'Offline, still works');
  return h('header', { class: 'top' }, h('div', { class: 'logo', html: LOGO + '<span>qzec</span>' }), h('div', { class: 'sp' }), net);
}
addEventListener('online', render);
addEventListener('offline', render);

// ---------- shared components ----------
// Animated QR of a payload inside a sheet body.
async function showCode(container, obj, { fps = 6 } = {}) {
  const text = await encodePayload(obj);
  const frames = toFrames(text);
  const canvas = h('canvas');
  const dots = h('div', { class: 'dots' }, frames.map(() => h('i')));
  const counter = h('div', { class: 'tiny', style: { textAlign: 'center' } });
  const anim = new AnimatedQR(canvas, frames, {
    fps,
    size: Math.min(340, window.innerWidth - 70),
    onFrame: (i, n) => {
      [...dots.children].forEach((d, k) => d.classList.toggle('on', k === i));
      counter.textContent = n > 1 ? `Frame ${i + 1} of ${n} · ${(text.length / 1024).toFixed(1)} KB` : `${(text.length / 1024).toFixed(1)} KB`;
    },
  });
  const seg = h('div', { class: 'seg' }, [['Slow', 3], ['Normal', 6], ['Fast', 10]].map(([l, f]) => {
    const b = h('button', { class: f === fps ? 'on' : '', onclick: () => {
      anim.setFps(f);
      [...seg.children].forEach((x) => x.classList.toggle('on', x === b));
    } }, l);
    return b;
  }));
  container.append(
    h('div', { class: 'qrbox' }, canvas),
    frames.length > 1 ? dots : null,
    counter,
    h('div', { class: 'row', style: { justifyContent: 'center', margin: '10px 0' } },
      frames.length > 1 ? seg : null,
      h('button', { class: 'btn', onclick: () => copyText(text) }, icon('copy'), 'Copy code'),
      navigator.share ? h('button', { class: 'btn', onclick: () => navigator.share({ text }).catch(() => {}) }, icon('share')) : null),
  );
  anim.start();
  return { stop: () => anim.stop(), text };
}

// Camera scanner (with animated-QR assembly) plus a paste fallback.
function scanInto(container, { hint, onText, onCleanup }) {
  const video = h('video', { playsinline: true, muted: true });
  const bar = h('i');
  const status = h('div', { class: 'hint', style: { textAlign: 'center' } }, 'Starting camera…');
  const col = new FrameCollector();
  let finished = false;
  const finish = (t) => {
    if (finished) return;
    finished = true;
    scanner.stop();
    onText(t.trim());
  };
  const scanner = new Scanner(video, (str) => {
    if (finished) return;
    if (isAddress(str.trim())) return finish(str);
    const r = col.push(str);
    if (r.ignored) return;
    bar.style.width = Math.round((100 * r.have) / Math.max(1, r.total)) + '%';
    status.textContent = r.done ? 'Got it' : `Scanning… ${r.have} of ${r.total} frames`;
    if (r.done) finish(r.text);
  });
  onCleanup(() => scanner.stop());
  const paste = h('textarea', { class: 'in', placeholder: 'qzec:… or qz1…' });
  container.append(
    hint ? h('p', { class: 'muted small', style: { marginTop: 0 } }, hint) : null,
    h('div', { class: 'video' }, video, h('div', { class: 'frame' })),
    h('div', { class: 'prog', style: { marginTop: '10px' } }, bar),
    status,
    h('details', { style: { marginTop: '12px' } },
      h('summary', { class: 'small muted', style: { cursor: 'pointer' } }, 'No camera? Paste the code'),
      paste,
      h('button', { class: 'btn block', style: { marginTop: '8px' }, onclick: () => paste.value.trim() && finish(paste.value) }, 'Use pasted code')),
  );
  scanner.start().then(() => (status.textContent = 'Point the camera at the QR code'), (e) => {
    status.textContent = e.name === 'NotAllowedError' ? 'Camera permission denied. Paste the code below.' : e.message || 'Camera unavailable. Paste the code below.';
    container.querySelector('details').open = true;
  });
}

async function decodeOrToast(text) {
  try {
    return await decodePayload(text);
  } catch (e) {
    toast(e.message, true);
    return null;
  }
}

function resultView({ ok, title, amount, sub, checks = [], actions = [] }) {
  return h('div', {},
    h('div', { class: 'result' },
      h('div', { class: 'ring ' + (ok ? 'ok' : 'x') }, icon(ok ? 'check' : 'x')),
      amount != null ? h('div', { class: 'big' }, fmt(amount), h('small', { class: 'muted', style: { fontSize: '16px' } }, ' ZEC')) : null,
      h('div', { style: { fontWeight: 700 } }, title),
      sub ? h('div', { class: 'muted small' }, sub) : null),
    checks.length ? h('div', { class: 'checks' }, checks.map(([kind, text]) => h('div', { class: 'check' }, h('span', { class: 'b ' + kind }, kind === 'x' ? '✕' : kind === 'w' ? '!' : '✓'), h('span', {}, text)))) : null,
    actions.length ? h('div', { class: 'row', style: { marginTop: '8px' } }, actions) : null);
}

// Wallet <-> mint round trip. Same device: instant. Different devices: QR there and back.
function mintExchange(title, req, finish) {
  if (localMintServesWallet()) {
    const resp = req.type === 'deposit' ? mint.deposit(req) : mint.claim(req);
    save();
    sheet(title, (ctx) => {
      try {
        ctx.body.append(finish(resp, ctx));
      } catch (e) {
        ctx.body.append(resultView({ ok: false, title: 'Could not finish', sub: e.message }));
      }
      save();
    }, render);
    return;
  }
  sheet(title, async (ctx) => {
    ctx.body.append(h('div', { class: 'banner' }, h('b', {}, 'Step 1 of 2. '), 'Show this code to the mint device. It scans it with "Scan a wallet request".'));
    const shown = await showCode(ctx.body, req);
    ctx.onCleanup(shown.stop);
    ctx.body.append(h('button', { class: 'btn primary block', onclick: () => scanMintAnswer(ctx, shown, finish) }, icon('scan'), "Next: scan the mint's answer"));
  }, render);
}
function scanMintAnswer(ctx, shown, finish) {
  shown?.stop();
  ctx.body.replaceChildren(h('div', { class: 'banner' }, h('b', {}, 'Step 2 of 2. '), "Scan the answer code shown on the mint device."));
  scanInto(ctx.body, {
    onCleanup: ctx.onCleanup,
    onText: async (t) => {
      const resp = await decodeOrToast(t);
      if (!resp) return ctx.close();
      ctx.body.replaceChildren();
      try {
        ctx.body.append(finish(resp, ctx));
      } catch (e) {
        ctx.body.append(resultView({ ok: false, title: 'Could not finish', sub: e.message }));
      }
      save();
    },
  });
}

function finishDeposit(resp) {
  if (resp.type !== 'minted') throw new Error('That is not a deposit answer');
  const amt = wallet.finishDeposit(resp);
  return resultView({ ok: true, title: 'Deposited (simulated)', amount: amt, checks: [['ok', 'Every note checked against the mint proof (DLEQ)'], ['w', 'Demo build: no real ZEC was moved']] });
}
function finishClaim(resp) {
  if (resp.type !== 'claimed') throw new Error('That is not a claim answer');
  const r = wallet.finishClaim(resp);
  if (!r.ok) {
    const cheater = r.bad?.find((b) => b.cheater)?.cheater;
    return resultView({
      ok: false, title: 'Mint rejected some notes', sub: r.reason,
      checks: [
        ...(cheater ? [['x', `Double-spend: the same notes were also given to someone else. Cheater: ${short(cheater)}`]] : []),
        ...(r.lost ? [['w', `${fmt(r.lost)} ZEC removed from this wallet. Claim again to settle the rest.`]] : []),
      ],
    });
  }
  return resultView({
    ok: true, title: r.withdrawn ? 'Settled and withdrawn' : 'Settled at the mint', amount: r.amount,
    checks: [
      ['ok', 'Offline payments are now final'],
      ['ok', 'Notes re-split so you can pay most amounts offline again'],
      ...(r.withdrawn ? [['w', `${fmt(r.withdrawn)} ZEC withdrawn (simulated tx ${r.tx.slice(0, 12)}…)`]] : []),
    ],
  });
}

// ---------- views ----------
const VIEWS = {
  wallet() {
    const b = wallet.balance();
    const out = [];
    if (!wallet.mint) {
      out.push(h('div', { class: 'card' },
        h('h3', {}, 'Connect to a mint'),
        h('p', {}, 'The mint holds ZEC and signs ecash notes. Scan its code once, then you can pay and verify fully offline.'),
        h('div', { class: 'row wrap', style: { marginTop: '10px' } },
          h('button', { class: 'btn primary', onclick: connectMint }, icon('scan'), 'Scan mint code'),
          mint ? h('button', { class: 'btn', onclick: () => { wallet.setMint(mint.info()); save(); toast('Connected to ' + mint.name); render(); } }, 'Use the mint on this device') : null,
          h('button', { class: 'btn ghost', onclick: () => go('demo') }, icon('play'), 'Try the demo'))));
    }
    out.push(h('div', { class: 'card balance' },
      h('div', { class: 'row' }, h('div', { class: 'lbl' }, 'Balance'), h('div', { class: 'sp', style: { flex: 1 } }), h('span', { class: 'chip pq' }, icon('atom'), 'Quantum-safe transfers')),
      h('div', { class: 'big' }, fmt(b.total), h('small', {}, 'ZEC')),
      h('div', { class: 'split' },
        h('div', {}, h('b', {}, fmt(b.settled)), h('span', {}, 'Settled at mint')),
        h('div', {}, h('b', { class: b.offline ? 'pos' : '' }, fmt(b.offline)), h('span', {}, 'Received offline'))),
      h('p', { class: 'small', style: { margin: '10px 0 0' } }, b.total ? `Pay any amount up to ${fmt(b.reach)} ZEC offline${b.reach < b.total ? ', or settle at the mint to re-split your notes and raise this' : ''}.` : 'No notes yet.')));
    if (wallet.mint) {
      out.push(h('div', { class: 'grid3', style: { marginBottom: '12px' } },
        h('button', { class: 'btn tall', onclick: depositFlow }, icon('plus'), 'Add ZEC'),
        h('button', { class: 'btn tall', onclick: () => claimFlow(), disabled: !b.count }, icon('refresh'), 'Settle'),
        h('button', { class: 'btn tall', onclick: withdrawFlow, disabled: !b.count }, icon('out'), 'Withdraw')));
      const pend = wallet.s.pendingClaim || Object.keys(wallet.s.pending).length;
      if (pend && !localMintServesWallet()) {
        out.push(h('div', { class: 'banner' }, 'A mint request is waiting for its answer. ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); sheet('Mint answer', (ctx) => scanMintAnswer(ctx, null, (resp) => (resp.type === 'minted' ? finishDeposit(resp) : finishClaim(resp))), render); } }, 'Scan answer')));
      }
      if (b.offline) out.push(h('div', { class: 'banner' }, `${fmt(b.offline)} ZEC was received offline. It verified, but it becomes final only after you settle at the mint (that is when a double-spend would be caught).`));
    }
    const hist = wallet.s.history;
    const ICON = { deposit: 'plus', sent: 'send', received: 'recv', claimed: 'refresh', withdraw: 'out', rejected: 'warn', cancelled: 'refresh' };
    const SIGN = { deposit: '+', received: '+', sent: '−', withdraw: '−', rejected: '−', claimed: '', cancelled: '+' };
    out.push(h('div', { class: 'card' },
      h('h3', {}, 'Activity'),
      hist.length ? h('div', { class: 'list' }, hist.slice(0, 30).map((x) => h('div', { class: 'li' },
        h('div', { class: 'ic' }, icon(ICON[x.kind] || 'wallet')),
        h('div', { class: 'mid' }, h('div', {}, x.note), h('div', { class: 'tiny' }, new Date(x.t).toLocaleString(), x.peer ? ' · ' + short(x.peer) : '')),
        h('div', { class: 'amt ' + (x.kind === 'rejected' ? 'badc' : SIGN[x.kind] === '+' ? 'pos' : '') }, SIGN[x.kind] + fmt(x.amount))))) : h('p', {}, 'Nothing yet.')));
    out.push(h('details', { class: 'card' },
      h('summary', {}, 'What is quantum-safe here?'),
      h('p', {}, 'Every offline transfer is signed twice: a classic Schnorr signature and a post-quantum ML-DSA-44 signature (NIST FIPS 204). A payment is accepted only if both are valid, so even a future quantum computer that breaks elliptic curves could not redirect or forge a transfer.'),
      h('p', {}, 'Honest limit: the mint\'s blind signatures on the notes themselves are still classic (secp256k1). There is no standard post-quantum blind signature yet.'),
      h('p', {}, 'Your address: ', h('span', { class: 'mono' }, wallet.address))));
    out.push(h('details', { class: 'card' },
      h('summary', {}, 'Settings'),
      h('p', {}, 'Demo software. Deposits and withdrawals are simulated. Do not use real funds.'),
      h('div', { class: 'row wrap' },
        wallet.mint ? h('button', { class: 'btn', onclick: connectMint }, 'Change mint') : null,
        h('button', { class: 'btn danger', onclick: () => {
          if (!confirm('Delete this wallet and all its notes? This cannot be undone.')) return;
          wallet = Wallet.create();
          save();
          render();
        } }, 'Reset wallet'))));
    return out;
  },

  pay() {
    if (!wallet.mint) return [h('div', { class: 'card' }, h('h3', {}, 'Connect a mint first'), h('p', {}, 'Go to Wallet and scan the mint code.'), h('button', { class: 'btn primary', onclick: () => go('wallet') }, 'Go to Wallet'))];
    const b = wallet.balance();
    const to = h('input', { class: 'in', placeholder: 'qz1…', autocomplete: 'off', spellcheck: 'false' });
    const amt = h('input', { class: 'in amt', placeholder: '0.00', inputmode: 'decimal' });
    const cheat = h('input', { type: 'checkbox' });
    const err = h('div', { class: 'err' });
    const create = () => {
      err.textContent = '';
      const a = toUnits(amt.value);
      try {
        if (!isAddress(to.value.trim())) throw new Error('Enter or scan the receiver\'s qz1 address');
        if (!(a > 0)) throw new Error('Enter an amount');
        const payload = wallet.pay(a, to.value.trim(), { cheat: cheat.checked });
        save();
        sheet('Show to the receiver', async (ctx) => {
          ctx.body.append(h('div', { class: 'banner pq' }, icon('atom'), ' Signed with Schnorr + ML-DSA-44. The receiver can verify it with no internet.'));
          const shown = await showCode(ctx.body, payload);
          ctx.onCleanup(shown.stop);
          ctx.body.append(
            h('p', { class: 'small muted', style: { textAlign: 'center' } }, `${fmt(a)} ZEC to ${short(payload.to)} · keep the screen on until their scan completes`),
            h('div', { class: 'row' },
              h('button', { class: 'btn primary', style: { flex: 1 }, onclick: ctx.close }, 'Done'),
              h('button', { class: 'btn danger', onclick: () => {
                if (!confirm('Only cancel if the receiver did NOT scan it. If both of you later claim, the mint will flag you as a double-spender. Cancel?')) return;
                wallet.cancelPayment(payload);
                save();
                toast('Payment cancelled');
                ctx.close();
              } }, 'Cancel payment')));
        }, render);
      } catch (e) {
        err.textContent = e.message;
      }
    };
    return [
      h('div', { class: 'card' },
        h('h3', {}, 'Pay offline'),
        h('p', {}, 'Ask the receiver to open Receive and show their address code.'),
        h('label', { class: 'f' }, 'To'),
        h('div', { class: 'inwrap' }, to, h('button', { class: 'btn', onclick: () => sheet('Scan address', (ctx) => scanInto(ctx.body, { hint: 'Scan the address code on the receiver\'s Receive screen.', onCleanup: ctx.onCleanup, onText: (t) => {
          if (isAddress(t)) to.value = t;
          else toast('That is not a qz1 address', true);
          ctx.close();
        } })) }, icon('scan'), 'Scan')),
        h('label', { class: 'f' }, 'Amount (ZEC)'),
        amt,
        h('div', { class: 'hint' }, `Balance ${fmt(b.total)} ZEC · pay offline up to ${fmt(b.reach)} ZEC (no change offline, like cash)`),
        err,
        h('button', { class: 'btn primary block', style: { marginTop: '14px' }, onclick: create }, icon('send'), 'Create payment')),
      h('details', { class: 'card' },
        h('summary', {}, 'Demo: double-spend test'),
        h('p', {}, 'Keeps a copy of the notes after paying, so you can try to spend them twice. Both receivers will see "verified offline", but the second one to settle is rejected and the mint names you.'),
        h('label', { class: 'toggle' }, cheat, 'Keep a copy (cheat mode)')),
    ];
  },

  receive() {
    const canvas = h('canvas');
    setTimeout(() => drawQR(canvas, wallet.address, { size: 260 }), 0);
    return [
      h('div', { class: 'card', style: { textAlign: 'center' } },
        h('h3', {}, 'Your address'),
        h('p', {}, 'The payer scans this, then shows you their payment code.'),
        h('div', { class: 'qrbox' }, canvas),
        h('div', { class: 'mono', style: { margin: '4px 0 10px' } }, wallet.address),
        h('div', { class: 'row', style: { justifyContent: 'center' } },
          h('button', { class: 'btn', onclick: () => copyText(wallet.address) }, icon('copy'), 'Copy'),
          h('button', { class: 'btn primary', onclick: receiveFlow, disabled: !wallet.mint }, icon('scan'), 'Scan payment'))),
      !wallet.mint ? h('div', { class: 'banner' }, 'Connect a mint in Wallet first, so payments can be checked against its keys.') : null,
      h('div', { class: 'card' },
        h('h3', {}, 'What gets checked, offline'),
        h('div', { class: 'checks' },
          h('div', { class: 'check' }, h('span', { class: 'b ok' }, '✓'), 'The notes were really signed by your mint (DLEQ proof)'),
          h('div', { class: 'check' }, h('span', { class: 'b ok' }, '✓'), 'The payer owned the notes and signed them over to you (Schnorr)'),
          h('div', { class: 'check' }, h('span', { class: 'b pq' }, '✓'), 'The same transfer is also signed with ML-DSA-44 (post-quantum)'),
          h('div', { class: 'check' }, h('span', { class: 'b w' }, '!'), 'Double-spend shows up only when you settle at the mint. Keep offline amounts small.'))),
    ];
  },

  mint() {
    if (!mint) {
      const name = h('input', { class: 'in', value: 'Community mint', maxlength: 40 });
      return [
        h('div', { class: 'card' },
          h('h3', {}, 'Run a mint on this device'),
          h('p', {}, 'One device (for example a shop or a community organizer) can be the mint. It signs notes and settles payments. Wallets talk to it by QR, so it also works offline.'),
          h('label', { class: 'f' }, 'Mint name'), name,
          h('button', { class: 'btn primary block', style: { marginTop: '14px' }, onclick: () => {
            mint = Mint.create(name.value.trim() || 'Community mint');
            save();
            render();
          } }, icon('mint'), 'Make this device a mint')),
        h('div', { class: 'banner' }, 'Demo build: deposits and withdrawals are simulated and the mint is custodial. Do not use real funds.'),
      ];
    }
    const st = mint.stats();
    return [
      h('div', { class: 'card balance' },
        h('div', { class: 'row' }, h('div', { class: 'lbl' }, mint.name), h('div', { style: { flex: 1 } }), h('span', { class: 'chip gold mono' }, mint.id)),
        h('div', { class: 'big' }, fmt(st.reserve), h('small', {}, 'ZEC')),
        h('div', { class: 'muted small', style: { marginTop: '-6px', marginBottom: '10px' } }, 'Reserve (simulated)'),
        h('div', { class: 'grid3' },
          h('div', { class: 'stat' }, h('b', {}, fmt(st.circulating)), h('span', {}, 'Ecash out')),
          h('div', { class: 'stat' }, h('b', {}, st.spent), h('span', {}, 'Notes settled')),
          h('div', { class: 'stat' }, h('b', { class: st.cheats ? 'badc' : '' }, st.cheats), h('span', {}, 'Cheats caught')))),
      h('div', { class: 'row', style: { marginBottom: '12px' } },
        h('button', { class: 'btn primary', style: { flex: 1 }, onclick: mintScanFlow }, icon('scan'), 'Scan a wallet request'),
        h('button', { class: 'btn', style: { flex: 1 }, onclick: () => sheet('Mint code', async (ctx) => {
          ctx.body.append(h('p', { class: 'muted small', style: { marginTop: 0 } }, 'Wallets scan this once to connect (Wallet → Scan mint code).'));
          const s = await showCode(ctx.body, mint.info());
          ctx.onCleanup(s.stop);
        }) }, 'Show mint code')),
      !localMintServesWallet() ? h('button', { class: 'btn block', style: { marginBottom: '12px' }, onclick: () => {
        try {
          wallet.setMint(mint.info());
          save();
          toast('Your wallet now uses this mint');
          render();
        } catch (e) {
          toast(e.message, true);
        }
      } }, 'Connect my wallet on this device to this mint') : null,
      st.cheats ? h('div', { class: 'card' },
        h('h3', {}, 'Double-spends caught'),
        h('div', { class: 'list' }, mint.s.cheats.slice(0, 10).map((c) => h('div', { class: 'li' },
          h('div', { class: 'ic', style: { color: 'var(--bad)' } }, icon('warn')),
          h('div', { class: 'mid' }, h('div', {}, 'Cheater ', h('span', { class: 'mono' }, short(c.cheater))), h('div', { class: 'tiny' }, `Signed the same note to ${short(c.first.to === 'MINT' ? 'the mint' : c.first.to)} and ${short(c.second.to === 'MINT' ? 'the mint' : c.second.to)} · both signatures kept as proof`)),
          h('div', { class: 'amt badc' }, fmt(c.amount)))))) : null,
      h('div', { class: 'card' },
        h('h3', {}, 'Mint log'),
        mint.s.log.length ? h('div', { class: 'list' }, mint.s.log.slice(0, 20).map((l) => h('div', { class: 'li' }, h('div', { class: 'mid' }, h('div', { style: { fontWeight: 500 } }, l.msg), h('div', { class: 'tiny' }, new Date(l.t).toLocaleString()))))) : h('p', {}, 'Nothing yet.')),
      h('details', { class: 'card' },
        h('summary', {}, 'Danger zone'),
        h('p', {}, 'Deleting the mint deletes its keys. Notes it issued can never be settled.'),
        h('button', { class: 'btn danger', onclick: () => {
          if (!confirm('Delete this mint and its keys? Notes it issued become worthless.')) return;
          mint = null;
          store.del('qz.mint');
          render();
        } }, 'Delete mint')),
    ];
  },

  demo() {
    const box = h('div');
    viewCleanup.push(renderDemo(box));
    return [box];
  },
};

// ---------- flows ----------
function connectMint() {
  sheet('Connect a mint', (ctx) => scanInto(ctx.body, {
    hint: 'On the mint device: Mint → Show mint code.',
    onCleanup: ctx.onCleanup,
    onText: async (t) => {
      const info = await decodeOrToast(t);
      ctx.close();
      if (!info) return;
      try {
        wallet.setMint(info);
        save();
        toast('Connected to ' + info.name);
      } catch (e) {
        toast(e.message, true);
      }
      render();
    },
  }));
}

function amountSheet(title, label, cta, onOk) {
  sheet(title, (ctx) => {
    const amt = h('input', { class: 'in amt', placeholder: '0.00', inputmode: 'decimal' });
    const err = h('div', { class: 'err' });
    ctx.body.append(h('label', { class: 'f' }, label), amt, err,
      h('button', { class: 'btn primary block', style: { marginTop: '14px' }, onclick: () => {
        const a = toUnits(amt.value);
        if (!(a > 0)) return (err.textContent = 'Enter an amount');
        try {
          ctx.close();
          onOk(a);
        } catch (e) {
          toast(e.message, true);
        }
      } }, cta));
    setTimeout(() => amt.focus(), 50);
  });
}
function depositFlow() {
  amountSheet('Add ZEC (demo deposit)', 'Amount (ZEC)', 'Request notes', (a) => {
    const req = wallet.depositRequest(a);
    save();
    mintExchange('Deposit', req, finishDeposit);
  });
}
function claimFlow(withdraw = null) {
  try {
    const req = wallet.claimRequest({ withdraw });
    save();
    mintExchange(withdraw ? 'Withdraw' : 'Settle at mint', req, finishClaim);
  } catch (e) {
    toast(e.message, true);
  }
}
function withdrawFlow() {
  sheet('Withdraw to Zcash', (ctx) => {
    const to = h('input', { class: 'in', placeholder: 'u1… or t1…', spellcheck: 'false' });
    const amt = h('input', { class: 'in amt', placeholder: '0.00', inputmode: 'decimal' });
    const err = h('div', { class: 'err' });
    ctx.body.append(h('div', { class: 'banner' }, 'Simulated: the mint returns a fake transaction id.'),
      h('label', { class: 'f' }, 'Zcash address'), to, h('label', { class: 'f' }, 'Amount (ZEC)'), amt, err,
      h('button', { class: 'btn primary block', style: { marginTop: '14px' }, onclick: () => {
        const a = toUnits(amt.value);
        if (!/^(t1|t3|zs|u1)[0-9a-zA-Z]{20,}$/.test(to.value.trim())) return (err.textContent = 'Enter a Zcash address (u1…, zs… or t1…)');
        if (!(a > 0)) return (err.textContent = 'Enter an amount');
        ctx.close();
        claimFlow({ amount: a, to: to.value.trim() });
      } }, 'Withdraw'));
  });
}
function receiveFlow() {
  sheet('Scan payment', (ctx) => scanInto(ctx.body, {
    hint: 'Hold steady until every frame is captured. Airplane mode is fine.',
    onCleanup: ctx.onCleanup,
    onText: async (t) => {
      ctx.body.replaceChildren();
      const pay = await decodeOrToast(t);
      if (!pay) return ctx.close();
      const r = wallet.receive(pay);
      save();
      ctx.setTitle(r.ok ? 'Payment received' : 'Payment rejected');
      ctx.body.append(r.ok
        ? resultView({ ok: true, title: 'Verified offline', amount: r.amount, sub: `from ${short(r.from)}${r.hops > 1 ? ` · passed through ${r.hops - 1} other wallet${r.hops > 2 ? 's' : ''}` : ''}`,
          checks: [['ok', `Mint signature on all ${r.notes} notes (DLEQ proof)`], ['ok', 'Classic signature (Schnorr)'], ['pq', 'Post-quantum signature (ML-DSA-44)'], ['ok', 'Sent to your address, nobody else can use it'], ['w', 'Not final yet: settle at the mint to make it yours for good']],
          actions: [h('button', { class: 'btn primary', style: { flex: 1 }, onclick: () => { ctx.close(); go('wallet'); } }, 'Done')] })
        : resultView({ ok: false, title: 'Not accepted', sub: r.reason, actions: [h('button', { class: 'btn', style: { flex: 1 }, onclick: ctx.close }, 'Close')] }));
      render();
    },
  }));
}
function mintScanFlow() {
  sheet('Scan a wallet request', (ctx) => scanInto(ctx.body, {
    hint: 'On the wallet: Add ZEC, Settle or Withdraw shows a request code.',
    onCleanup: ctx.onCleanup,
    onText: async (t) => {
      ctx.body.replaceChildren();
      const req = await decodeOrToast(t);
      if (!req) return ctx.close();
      let resp;
      if (req.type === 'deposit') resp = mint.deposit(req);
      else if (req.type === 'claim') resp = mint.claim(req);
      else {
        toast('That is not a wallet request', true);
        return ctx.close();
      }
      save();
      ctx.setTitle('Show answer to the wallet');
      ctx.body.append(resp.ok
        ? h('div', { class: 'banner' }, req.type === 'deposit' ? `Issued ${fmt(req.amount)} ZEC of notes.` : `Settled ${fmt(req.notes.reduce((x, n) => x + n.p.a, 0))} ZEC.`, ' Let the wallet scan this answer.')
        : h('div', { class: 'banner', style: { background: 'var(--badbg)', color: 'var(--bad)' } }, 'Rejected: ' + resp.reason + '. The wallet still needs this answer so it can drop the bad notes.'));
      const s = await showCode(ctx.body, resp);
      ctx.onCleanup(s.stop);
    },
  }), render);
}

render();

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
