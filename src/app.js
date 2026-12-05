import { Mint, Wallet, toUnits, fmt, short } from './core.js';
import { isAddress } from './crypto.js';
import { isZcashAddress } from './core.js';
import { normalizeMintUrl, api, fetchMintInfo } from './remote.js';
import { encodePayload, decodePayload, FrameCollector, FountainEncoder } from './codec.js';
import { drawQR, AnimatedQR, Scanner } from './qr.js';
import { h, icon, LOGO, toast, sheet, copyText } from './ui.js';
import { renderDemo } from './demo.js';
import { renderAbout } from './about.js';
import { nfcStatus, nfcOffer, nfcRead } from './nfc.js';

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
const localMintServesWallet = () => !wallet.s.mintUrl && mint && wallet.mint && wallet.mint.id === mint.id;
const remote = () => wallet.s.mintUrl || null;
const net = () => wallet.mint?.network || null; // 'test' | 'main' | null (demo mint)
const UNIT = () => (net() === 'test' ? 'TAZ' : 'ZEC');
const realChain = () => !!remote() && wallet.mint?.backend !== 'simulated';
const beta = () => !!remote() && !!wallet.mint?.beta;
const pausedNow = () => (remote() && wallet.mint?.paused) || {};
// Pull the latest limits, pause switches and status from the online mint (same mint only).
async function refreshMint() {
  if (!remote() || !navigator.onLine) return;
  try {
    const i = await fetchMintInfo(remote());
    if (i.id !== wallet.mint?.id) return;
    const before = JSON.stringify([wallet.mint.paused, wallet.mint.limits, wallet.mint.beta]);
    wallet.setMint(i);
    save();
    if (before !== JSON.stringify([i.paused, i.limits, i.beta])) render();
  } catch {
    /* offline or mint down: keep the last known info */
  }
}
let NFC = { ok: false };
nfcStatus().then((st) => {
  NFC = st;
  if (st.ok) render();
});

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
const firstVisit = !store.get('qz.seen');
store.set('qz.seen', 1);
let view = location.hash.slice(1) || (firstVisit ? 'about' : 'wallet');
if (view !== 'about' && !TABS.some((t) => t[0] === view)) view = 'wallet';
let viewCleanup = [];

function go(v) {
  view = v;
  history.replaceState(null, '', '#' + v);
  render();
}
function render() {
  viewCleanup.forEach((f) => f());
  viewCleanup = [];
  root.className = 'app' + (view === 'demo' || view === 'about' ? ' wide' : '');
  root.replaceChildren(header(), ...(VIEWS[view]() || []).filter(Boolean));
  tabsEl.replaceChildren(...TABS.map(([id, label, ic]) => h('button', { class: view === id ? 'on' : '', onclick: () => go(id) }, icon(ic), label)));
  window.scrollTo(0, 0);
}
function header() {
  const netChip = navigator.onLine ? h('span', { class: 'chip' }, h('i', { class: 'dot' }), 'Online') : h('span', { class: 'chip ok' }, icon('plane'), 'Offline, still works');
  return h('header', { class: 'top' },
    h('a', { class: 'logo', href: '#about', onclick: (e) => { e.preventDefault(); go('about'); }, html: LOGO + '<span>qzec</span>' }),
    h('div', { class: 'sp' }),
    net() === 'test' && view !== 'about' && view !== 'demo' ? h('span', { class: 'chip gold' }, 'Testnet') : null,
    view !== 'about' ? h('button', { class: 'chip', style: { cursor: 'pointer' }, onclick: () => go('about') }, 'About') : null,
    netChip);
}
addEventListener('hashchange', () => {
  const v = location.hash.slice(1);
  if (v && v !== view && (v === 'about' || TABS.some((t) => t[0] === v))) go(v);
});
addEventListener('online', render);
addEventListener('offline', render);

// ---------- shared components ----------
// Animated QR of a payload inside a sheet body.
async function showCode(container, obj, { fps = 6, onText } = {}) {
  const text = await encodePayload(obj);
  onText?.(text);
  const frames = new FountainEncoder(text);
  const canvas = h('canvas');
  const counter = h('div', { class: 'tiny', style: { textAlign: 'center' } });
  const kb = (text.length / 1024).toFixed(1);
  const anim = new AnimatedQR(canvas, frames, {
    fps,
    size: Math.min(340, window.innerWidth - 70),
    onFrame: (i, n, seq) => {
      counter.textContent = n > 1 ? `${kb} KB in ${n} parts · the receiver can catch any ${n} or so frames, in any order` : `${kb} KB`;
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
    counter,
    h('div', { class: 'row', style: { justifyContent: 'center', margin: '10px 0' } },
      frames.n > 1 ? seg : null,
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
    status.textContent = r.done ? 'Got it' : `Scanning… ${r.have} of ${r.total} parts`;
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
      amount != null ? h('div', { class: 'big' }, fmt(amount), h('small', { class: 'muted', style: { fontSize: '16px' } }, ' ' + UNIT())) : null,
      h('div', { style: { fontWeight: 700 } }, title),
      sub ? h('div', { class: 'muted small' }, sub) : null),
    checks.length ? h('div', { class: 'checks' }, checks.map(([kind, text]) => h('div', { class: 'check' }, h('span', { class: 'b ' + kind }, kind === 'x' ? '✕' : kind === 'w' ? '!' : '✓'), h('span', {}, text)))) : null,
    actions.length ? h('div', { class: 'row', style: { marginTop: '8px' } }, actions) : null);
}

// Wallet <-> mint round trip. Same device: instant. Different devices: QR there and back.
function mintExchange(title, req, finish) {
  if (remote()) {
    sheet(title, async (ctx) => {
      const wait = h('div', { class: 'result' }, h('div', { class: 'muted' }, req.withdraw ? 'Sending ZEC on-chain… this can take a minute.' : 'Talking to the mint…'));
      ctx.body.append(wait);
      try {
        const resp = await api(remote(), '/api/claim', req, { timeoutMs: req.withdraw ? 600000 : 30000 });
        ctx.body.replaceChildren(finish(resp, ctx));
      } catch (e) {
        ctx.body.replaceChildren(resultView({ ok: false, title: 'Not finished yet', sub: e.message, checks: [['w', 'Nothing is lost. Your wallet kept the request and will send the exact same one again, so it cannot be counted twice.']], actions: [h('button', { class: 'btn primary', style: { flex: 1 }, onclick: () => { ctx.close(); retryClaim(); } }, 'Try again')] }));
      }
      save();
    }, render);
    return;
  }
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
  return resultView({ ok: true, title: realChain() ? 'Deposit received' : 'Deposited (simulated)', amount: amt, checks: [['ok', 'Every note checked against the mint proof (DLEQ)'], realChain() ? ['ok', `Backed by ${UNIT()} the mint received on-chain`] : ['w', 'Demo mint: no real ZEC was moved']] });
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
      ...(r.withdrawn ? [[realChain() ? 'ok' : 'w', `${fmt(r.withdrawn)} ${UNIT()} sent${r.fee ? ` (fee ${fmt(r.fee)})` : ''}${realChain() ? '' : ' (simulated)'}`]] : []),
    ],
    actions: r.tx && realChain() ? [h('button', { class: 'btn', style: { flex: 1 }, onclick: () => copyText(r.tx) }, icon('copy'), 'Copy transaction id')] : [],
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
        h('p', {}, 'A mint holds the ZEC and signs your ecash notes. Connect once, then you can pay and verify fully offline.'),
        h('div', { class: 'row wrap', style: { marginTop: '10px' } },
          h('button', { class: 'btn primary', onclick: connectMint }, icon('mint'), 'Connect a mint'),
          mint ? h('button', { class: 'btn', onclick: () => { wallet.setMint(mint.info()); save(); toast('Connected to ' + mint.name); render(); } }, 'Use the mint on this device') : null,
          h('button', { class: 'btn ghost', onclick: () => go('demo') }, icon('play'), 'Try the demo'))));
    }
    if (beta()) {
      const L = wallet.mint.limits || {};
      out.push(h('div', { class: 'banner' }, icon('warn'), ' ', h('b', {}, 'Mainnet beta. '), `Real ZEC, held by this mint until you withdraw. Keep it tiny: up to ${fmt(L.maxDeposit || 0)} ZEC per deposit, ${fmt(L.maxOutstanding || 0)} ZEC across all users. `, h('a', { href: '#', onclick: (e) => { e.preventDefault(); termsSheet(); } }, 'Read the beta terms')));
    }
    const P = pausedNow();
    if (P.deposits || P.withdrawals) {
      out.push(h('div', { class: 'banner bad' }, h('b', {}, `${P.deposits && P.withdrawals ? 'Deposits and withdrawals are' : P.deposits ? 'Deposits are' : 'Withdrawals are'} paused by the mint. `, ), P.reason ? `Reason: ${P.reason}. ` : '', 'Your notes are safe and offline payments still work.'));
    }
    out.push(h('div', { class: 'card balance' },
      h('div', { class: 'row' }, h('div', { class: 'lbl' }, 'Balance'), h('div', { class: 'sp', style: { flex: 1 } }), h('span', { class: 'chip pq' }, icon('atom'), 'Quantum-safe transfers')),
      h('div', { class: 'big' }, fmt(b.total), h('small', {}, UNIT())),
      h('div', { class: 'split' },
        h('div', {}, h('b', {}, fmt(b.settled)), h('span', {}, 'Settled at mint')),
        h('div', {}, h('b', { class: b.offline ? 'pos' : '' }, fmt(b.offline)), h('span', {}, 'Received offline'))),
      h('p', { class: 'small', style: { margin: '10px 0 0' } }, b.total ? `Pay any amount up to ${fmt(b.reach)} ${UNIT()} offline${b.reach < b.total ? ', or settle at the mint to re-split your notes and raise this' : ''}.` : 'No notes yet.')));
    if (wallet.mint) {
      out.push(h('div', { class: 'grid3', style: { marginBottom: '12px' } },
        h('button', { class: 'btn tall', onclick: depositFlow }, icon('plus'), remote() ? 'Deposit' : 'Add ZEC'),
        h('button', { class: 'btn tall', onclick: () => claimFlow(), disabled: !b.count }, icon('refresh'), 'Settle'),
        h('button', { class: 'btn tall', onclick: withdrawFlow, disabled: !b.count }, icon('out'), 'Withdraw')));
      for (const q of wallet.s.deposits || []) {
        out.push(h('div', { class: 'banner' }, `Deposit of ${fmt(q.amount)} ${UNIT()} waiting. `, h('a', { href: '#', onclick: (e) => { e.preventDefault(); depositSheet(q); } }, 'Open')));
      }
      if (remote() && wallet.s.pendingClaim) {
        out.push(h('div', { class: 'banner' }, 'Your last request to the mint did not get an answer. ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); retryClaim(); } }, 'Send it again')));
      }
      const pend = wallet.s.pendingClaim || Object.keys(wallet.s.pending).length;
      if (pend && !localMintServesWallet() && !remote()) {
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
    const restoreIn = h('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' }, onchange: async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      try {
        restoreWallet(JSON.parse(await f.text()));
      } catch (err) {
        toast('Not a qzec backup: ' + err.message, true);
      }
    } });
    out.push(h('details', { class: 'card' },
      h('summary', {}, 'Backup and settings'),
      h('p', {}, 'Your notes live only on this device. A backup file holds them and your keys, so keep it private and make a new one after you receive money.'),
      h('div', { class: 'row wrap' },
        h('button', { class: 'btn', onclick: downloadBackup }, icon('out'), 'Download backup'),
        h('button', { class: 'btn', onclick: () => restoreIn.click() }, 'Restore from file'),
        restoreIn),
      h('hr', { class: 'sep' }),
      wallet.mint ? h('p', { class: 'small' }, 'Mint: ', h('b', {}, wallet.mint.name), remote() ? h('span', { class: 'mono' }, ' · ' + remote()) : ' · on this device') : null,
      h('p', {}, realChain() ? (net() === 'test' ? 'Connected to a testnet mint: TAZ are test coins with no value.' : 'Early software. Keep amounts small.') : 'Demo mint: deposits and withdrawals are simulated. Do not use real funds.'),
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
          if (NFC.ok) {
            const tip = h('div', { class: 'banner', style: { textAlign: 'center' } }, h('b', {}, 'Android with NFC: '), 'the receiver taps "Receive by NFC" and holds their phone against yours.');
            ctx.body.append(tip);
            const stopOffer = await nfcOffer(shown.text, { onServed: () => {
              tip.replaceChildren(h('b', {}, 'Sent by NFC. '), 'The other phone received the payment.');
              toast('Sent by NFC');
            } });
            ctx.onCleanup(stopOffer);
          }
          ctx.body.append(
            h('p', { class: 'small muted', style: { textAlign: 'center' } }, `${fmt(a)} ${UNIT()} to ${short(payload.to)} · keep the screen on until they have it`),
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
        h('p', {}, NFC.ok ? 'Ask the receiver to open Receive. Then scan their address code, or tap phones (NFC).' : 'Ask the receiver to open Receive and show their address code.'),
        h('label', { class: 'f' }, 'To'),
        h('div', { class: 'inwrap' }, to, h('button', { class: 'btn', onclick: () => sheet('Scan address', (ctx) => scanInto(ctx.body, { hint: 'Scan the address code on the receiver\'s Receive screen.', onCleanup: ctx.onCleanup, onText: (t) => {
          if (isAddress(t)) to.value = t;
          else toast('That is not a qz1 address', true);
          ctx.close();
        } })) }, icon('scan'), 'Scan')),
        NFC.ok ? h('button', { class: 'btn block', style: { marginTop: '8px' }, onclick: () => nfcSheet('Get address by NFC', 'The receiver keeps qzec open on Receive. Hold the phones back to back.', (t, ctx) => {
          if (isAddress(t.trim())) {
            to.value = t.trim();
            toast('Address received');
            amt.focus();
          } else toast('That was not an address. Ask them to open Receive.', true);
          ctx.close();
        }, { rerender: false }) }, icon('nfc'), 'Get address by NFC') : null,
        h('label', { class: 'f' }, `Amount (${UNIT()})`),
        amt,
        h('div', { class: 'hint' }, `Balance ${fmt(b.total)} ${UNIT()} · pay offline up to ${fmt(b.reach)} (no change offline, like cash)`),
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
    if (NFC.ok) {
      // While this screen is open, a payer's phone can read our address by tapping.
      let stop = null;
      let gone = false;
      nfcOffer(wallet.address).then((f) => (gone ? f() : (stop = f)));
      viewCleanup.push(() => {
        gone = true;
        stop?.();
      });
    }
    return [
      h('div', { class: 'card', style: { textAlign: 'center' } },
        h('h3', {}, 'Your address'),
        h('p', {}, NFC.ok ? 'The payer scans this or taps their phone on yours, then sends you the payment.' : 'The payer scans this, then shows you their payment code.'),
        h('div', { class: 'qrbox' }, canvas),
        h('div', { class: 'mono', style: { margin: '4px 0 10px' } }, wallet.address),
        h('div', { class: 'row wrap', style: { justifyContent: 'center' } },
          h('button', { class: 'btn', onclick: () => copyText(wallet.address) }, icon('copy'), 'Copy'),
          h('button', { class: 'btn primary', onclick: receiveFlow, disabled: !wallet.mint }, icon('scan'), 'Scan payment'),
          NFC.ok ? h('button', { class: 'btn primary', onclick: () => nfcSheet('Receive by NFC', 'Hold your phone against the payer\'s phone while it shows the payment.', (t, ctx) => showReceived(ctx, t)), disabled: !wallet.mint }, icon('nfc'), 'Receive by NFC') : null),
        NFC.ok && !NFC.enabled ? h('p', { class: 'hint' }, 'NFC is off. Turn it on in your phone settings to tap to pay.') : null),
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
    const remoteCard = remote() ? (() => {
      const st = wallet.mint.status || {};
      const card = h('div', { class: 'card' },
        h('div', { class: 'row' }, h('h3', { style: { flex: 1 } }, wallet.mint.name), h('span', { class: 'chip ' + (net() === 'test' ? 'gold' : 'ok') }, net() === 'test' ? 'Testnet' : beta() ? 'Mainnet beta' : 'Mainnet')),
        h('p', { class: 'mono' }, remote()),
        h('div', { class: 'grid3', style: { marginTop: '10px' } },
          h('div', { class: 'stat' }, h('b', { 'data-k': 'onchain' }, st.onchainZats != null ? fmt(Math.floor(st.onchainZats / 1000)) : '…'), h('span', {}, `${UNIT()} held on-chain`)),
          h('div', { class: 'stat' }, h('b', { 'data-k': 'out' }, st.outstandingUnits != null ? fmt(st.outstandingUnits) : '…'), h('span', {}, 'Ecash issued')),
          h('div', { class: 'stat' }, h('b', { 'data-k': 'h' }, st.height ?? '…'), h('span', {}, 'Block height'))),
        h('p', { class: 'small', 'data-k': 'sync' }, st.synced ? 'Synced with the Zcash network.' : 'Checking…'),
        beta() ? h('p', { class: 'small' }, `Beta limits: ${fmt(wallet.mint.limits?.maxDeposit || 0)} ZEC per deposit, ${fmt(wallet.mint.limits?.maxOutstanding || 0)} ZEC in total. Deposits count after ${wallet.mint.limits?.minConfMinutes || 0} minutes on-chain.`) : null,
        h('p', { class: 'small', 'data-k': 'pause' }, ''),
        h('p', { class: 'tiny' }, 'If "held on-chain" is at least "ecash issued", every note is backed by real coins. If that ever stops being true, the mint pauses withdrawals by itself.'));
      fetchMintInfo(remote()).then((i) => {
        const s2 = i.status || {};
        card.querySelector('[data-k=onchain]').textContent = s2.onchainZats != null ? fmt(Math.floor(s2.onchainZats / 1000)) : '?';
        card.querySelector('[data-k=out]').textContent = fmt(s2.outstandingUnits || 0);
        card.querySelector('[data-k=h]').textContent = s2.height ?? '?';
        const p2 = i.paused || {};
        card.querySelector('[data-k=pause]').textContent = p2.deposits || p2.withdrawals ? `Paused: ${[p2.deposits && 'deposits', p2.withdrawals && 'withdrawals'].filter(Boolean).join(' and ')}${p2.reason ? ` (${p2.reason})` : ''}.` : '';
        card.querySelector('[data-k=sync]').textContent = s2.synced ? `Synced with the Zcash network ${Math.max(0, Math.round((Date.now() - s2.lastSync) / 60000))} min ago.` : 'The mint is still syncing with the Zcash network.';
      }).catch((e) => (card.querySelector('[data-k=sync]').textContent = e.message));
      return card;
    })() : null;
    if (remoteCard) {
      return [remoteCard, h('details', { class: 'card' }, h('summary', {}, 'Run a demo mint on this device'), h('p', {}, 'For offline demos you can also turn this device into a small mint that talks to wallets by QR code. It has no real ZEC.'), h('button', { class: 'btn', onclick: () => { delete wallet.s.mintUrl; wallet.s.mint = wallet.s.notes.length ? wallet.s.mint : null; save(); render(); } }, wallet.s.notes.length ? 'Settle or withdraw your notes first' : 'Disconnect from the online mint'))];
    }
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

  about() {
    const box = h('div', { class: 'about' });
    viewCleanup.push(renderAbout(box, go));
    return [box];
  },

  demo() {
    const box = h('div');
    viewCleanup.push(renderDemo(box));
    return [box];
  },
};

// ---------- flows ----------
async function connectRemote(url, { quiet = false } = {}) {
  const base = normalizeMintUrl(url);
  const info = await fetchMintInfo(base);
  wallet.setMint(info);
  wallet.s.mintUrl = base;
  save();
  if (!quiet) toast('Connected to ' + info.name);
  render();
  return info;
}
function connectMint() {
  sheet('Connect a mint', (ctx) => {
    const url = h('input', { class: 'in', placeholder: 'https://your-mint.up.railway.app', autocomplete: 'off', spellcheck: 'false', inputmode: 'url' });
    const err = h('div', { class: 'err' });
    const go1 = h('button', { class: 'btn primary block', style: { marginTop: '12px' }, onclick: async () => {
      err.textContent = '';
      go1.disabled = true;
      try {
        await connectRemote(url.value);
        ctx.close();
      } catch (e) {
        err.textContent = e.message;
      }
      go1.disabled = false;
    } }, 'Connect');
    ctx.body.append(
      h('label', { class: 'f', style: { marginTop: 0 } }, 'Online mint address'), url, err, go1,
      h('p', { class: 'hint' }, 'An online mint takes real Zcash deposits and pays withdrawals. Anyone can run one from the qzec source code.'),
      h('hr', { class: 'sep' }),
      h('div', { class: 'row wrap' },
        h('button', { class: 'btn', onclick: () => {
          ctx.close();
          sheet('Scan mint code', (c2) => scanInto(c2.body, {
            hint: 'On a device running a demo mint: Mint → Show mint code.',
            onCleanup: c2.onCleanup,
            onText: async (t) => {
              const info = await decodeOrToast(t);
              c2.close();
              if (!info) return;
              try {
                wallet.setMint(info);
                delete wallet.s.mintUrl;
                save();
                toast('Connected to ' + info.name);
              } catch (e) {
                toast(e.message, true);
              }
              render();
            },
          }));
        } }, icon('scan'), 'Scan a demo mint code'),
        mint ? h('button', { class: 'btn', onclick: () => {
          try {
            wallet.setMint(mint.info());
            delete wallet.s.mintUrl;
            save();
            ctx.close();
            toast('Connected to ' + mint.name);
            render();
          } catch (e) {
            toast(e.message, true);
          }
        } }, 'Use the demo mint on this device') : null));
    setTimeout(() => url.focus(), 50);
  });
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
  if (!remote()) {
    amountSheet('Add ZEC (demo deposit)', 'Amount (ZEC)', 'Request notes', (a) => {
      const req = wallet.depositRequest(a);
      save();
      mintExchange('Deposit', req, finishDeposit);
    });
    return;
  }
  if (pausedNow().deposits) return toast('Deposits are paused by the mint right now. Try again later.', true);
  if (wallet.mint.requireTerms && !(wallet.s.terms || {})[wallet.mint.id]) return termsSheet(depositFlow);
  const L = wallet.mint.limits || {};
  const max = L.maxDeposit != null && L.room != null ? Math.min(L.maxDeposit, L.room) : L.maxDeposit;
  if (max === 0) return toast('This mint is full for now (beta limit reached). Try again later.', true);
  amountSheet(`Deposit ${UNIT()}`, `Amount (${UNIT()})${max ? ` · max ${fmt(max)}` : ''}`, 'Get deposit address', async (a) => {
    try {
      if (max && a > max) throw new Error(`The most you can deposit right now is ${fmt(max)} ${UNIT()}`);
      const q = await api(remote(), '/api/deposit/quote', { amount: a, acceptedTerms: !!(wallet.s.terms || {})[wallet.mint.id] });
      wallet.s.deposits = [...(wallet.s.deposits || []), { id: q.id, amount: q.amount, createdAt: Date.now() }];
      save();
      render();
      depositSheet(q);
    } catch (e) {
      toast(e.message, true);
    }
  });
}

// Beta terms: shown before the first deposit on a mainnet beta mint, and from the banner.
function termsSheet(then = null) {
  sheet('Before you deposit real ZEC', (ctx) => {
    const L = wallet.mint.limits || {};
    const items = [
      'This is beta software. It may have bugs, and the mint can be paused at any time.',
      'The mint operator holds the ZEC behind your notes until you withdraw. If the mint disappears, so does that ZEC.',
      `Deposits are capped at ${fmt(L.maxDeposit || 0)} ZEC each and ${fmt(L.maxOutstanding || 0)} ZEC for the whole mint. Only deposit what you are fine losing.`,
      'Your notes live only on this device. Back up your wallet (Settings) and do not clear the browser data.',
      'Offline payments become final only when the receiver settles at the mint. That is when a double-spend is caught.',
    ];
    const boxes = items.map(() => h('input', { type: 'checkbox' }));
    const ok = h('button', { class: 'btn primary block', style: { marginTop: '14px' }, disabled: true, onclick: () => {
      wallet.s.terms = { ...(wallet.s.terms || {}), [wallet.mint.id]: Date.now() };
      save();
      ctx.close();
      render();
      if (then) then();
    } }, then ? 'I understand, continue' : 'I understand');
    const upd = () => (ok.disabled = !boxes.every((b) => b.checked));
    boxes.forEach((b) => b.addEventListener('change', upd));
    ctx.body.append(...[
      h('p', { class: 'small', style: { marginTop: 0 } }, 'qzec mainnet is in beta. Please read and tick each line.'),
      h('div', { class: 'checks' }, items.map((t, i) => h('label', { class: 'check', style: { cursor: 'pointer' } }, boxes[i], h('span', {}, t)))),
      (wallet.s.terms || {})[wallet.mint.id] ? h('p', { class: 'tiny' }, 'You already accepted these on this device.') : null,
      ok].filter(Boolean));
  });
}

// Shows where to send ZEC, waits for the mint to see it on-chain, then collects the notes.
function depositSheet(q0) {
  sheet(`Deposit ${fmt(q0.amount)} ${UNIT()}`, async (ctx) => {
    let alive = true;
    ctx.onCleanup(() => (alive = false));
    const status = h('div', { class: 'banner' }, 'Loading…');
    const holder = h('div');
    ctx.body.append(status, holder);
    let q;
    try {
      q = await api(remote(), `/api/deposit/${q0.id}`);
    } catch (e) {
      status.textContent = e.message;
      return;
    }
    const cv = h('canvas');
    drawQR(cv, q.uri, { size: Math.min(280, window.innerWidth - 90) });
    holder.append(
      h('p', { class: 'small muted', style: { marginTop: 0 } }, `Scan with a Zcash wallet (Zashi, Zingo, YWallet…). The code already holds the amount and the memo.`),
      h('div', { class: 'qrbox' }, cv),
      h('div', { class: 'row wrap', style: { justifyContent: 'center', marginBottom: '10px' } },
        h('a', { class: 'btn primary', href: q.uri }, 'Open in wallet app'),
        h('button', { class: 'btn', onclick: () => copyText(q.uri) }, icon('copy'), 'Copy payment link')),
      h('details', {},
        h('summary', { class: 'small muted', style: { cursor: 'pointer' } }, 'Paying by hand? Address, amount and memo'),
        h('div', { class: 'kv', style: { marginTop: '8px' } },
          h('span', {}, 'Amount'), h('span', {}, `${(q.zats / 1e8).toFixed(8).replace(/0+$/, '').replace(/\.$/, '')} ${UNIT()}`),
          h('span', {}, 'Memo (required)'), h('span', { class: 'mono' }, q.memo)),
        h('div', { class: 'mono', style: { margin: '8px 0' } }, q.address),
        h('div', { class: 'row wrap' },
          h('button', { class: 'btn', onclick: () => copyText(q.address) }, 'Copy address'),
          h('button', { class: 'btn', onclick: () => copyText(q.memo) }, 'Copy memo'))));
    const drop = () => {
      wallet.s.deposits = (wallet.s.deposits || []).filter((d) => d.id !== q0.id);
      save();
    };
    const show = (st) => {
      const mins = q?.confirmMinutes || 0;
      if (st === 'waiting' && q?.seen && mins) status.replaceChildren(h('b', {}, 'Payment seen on-chain. '), `For safety the mint waits about ${mins} minutes of confirmations before issuing notes. You can close this, it keeps waiting.`);
      else if (st === 'waiting') status.replaceChildren(h('b', {}, 'Waiting for your payment. '), mins ? `After it is mined, the mint waits about ${mins} minutes of confirmations, checked every minute. You can close this, it keeps waiting.` : 'It shows up after one block confirmation (about 75 seconds), checked every minute. You can close this, it keeps waiting.');
      else if (st === 'paid') status.replaceChildren(h('b', {}, 'Payment confirmed. '), 'Collecting your notes…');
      else if (st === 'expired') status.replaceChildren('This deposit request expired. If you already paid, contact the mint operator with the memo.');
    };
    show(q.state);
    const collect = async () => {
      const rec = (wallet.s.deposits || []).find((d) => d.id === q0.id) || { id: q0.id, amount: q.amount };
      if (!rec.req) {
        rec.req = wallet.depositRequest(q.amount);
        wallet.s.deposits = [...(wallet.s.deposits || []).filter((d) => d.id !== q0.id), rec];
        save();
      }
      const resp = await api(remote(), `/api/deposit/${q0.id}/issue`, rec.req);
      const view = finishDeposit(resp);
      drop();
      ctx.body.replaceChildren(view);
      render();
    };
    while (alive) {
      try {
        if (q.state === 'paid') {
          show('paid');
          await collect();
          return;
        }
        if (q.state === 'issued') {
          status.replaceChildren('Notes for this deposit were already collected.');
          drop();
          return;
        }
        if (q.state === 'expired') {
          drop();
          return show('expired');
        }
        await new Promise((r) => setTimeout(r, 8000));
        if (!alive) return;
        q = await api(remote(), `/api/deposit/${q0.id}`);
        show(q.state);
      } catch (e) {
        status.replaceChildren(h('b', {}, 'Connection problem. '), e.message, ' Retrying…');
        await new Promise((r) => setTimeout(r, 8000));
      }
    }
  }, render);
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
function retryClaim() {
  const req = wallet.s.pendingClaim?.req;
  if (!req) return toast('Nothing to resend');
  mintExchange(req.withdraw ? 'Withdraw' : 'Settle at mint', req, finishClaim);
}
function withdrawFlow() {
  sheet(`Withdraw ${UNIT()}`, (ctx) => {
    const n = net();
    const fee = wallet.mint.fees?.withdraw || 0;
    const to = h('input', { class: 'in', placeholder: n === 'test' ? 'utest1…' : 'u1… or t1…', spellcheck: 'false', autocomplete: 'off' });
    const amt = h('input', { class: 'in amt', placeholder: '0.00', inputmode: 'decimal' });
    const err = h('div', { class: 'err' });
    const b = wallet.balance();
    ctx.body.append(...[
      pausedNow().withdrawals ? h('div', { class: 'banner bad' }, h('b', {}, 'Withdrawals are paused by the mint. '), pausedNow().reason ? `Reason: ${pausedNow().reason}. ` : '', 'Your notes stay safe. Try again later.') : null,
      realChain() ? h('div', { class: 'banner' }, `The mint sends real ${UNIT()} on-chain.${fee ? ` Network fee: ${fmt(fee)} ${UNIT()}.` : ''}`) : h('div', { class: 'banner' }, 'Demo mint: the transaction id is simulated.'),
      h('label', { class: 'f' }, `Zcash ${n === 'test' ? 'testnet ' : ''}address`), to,
      h('label', { class: 'f' }, `Amount (${UNIT()})`), amt,
      h('div', { class: 'hint' }, `Available ${fmt(b.total)} ${UNIT()}${fee ? `, so up to ${fmt(Math.max(0, b.total - fee))} after the fee` : ''}`),
      err,
      h('button', { class: 'btn primary block', style: { marginTop: '14px' }, onclick: () => {
        const a = toUnits(amt.value);
        const addr = to.value.trim();
        if (!isZcashAddress(addr, n || undefined)) return (err.textContent = n === 'test' ? 'Enter a testnet address (utest1…, ztestsapling1… or tm…)' : 'Enter a Zcash address (u1…, zs… or t1…)');
        if (!(a > 0)) return (err.textContent = 'Enter an amount');
        if (a + fee > b.total) return (err.textContent = 'Not enough balance for this amount plus the fee');
        ctx.close();
        claimFlow({ amount: a, to: addr, fee });
      } }, 'Withdraw')].filter(Boolean));
  });
}

function downloadBackup() {
  const data = JSON.stringify({ qzecBackup: 1, at: new Date().toISOString(), wallet: wallet.toJSON() }, null, 1);
  const a = h('a', { href: URL.createObjectURL(new Blob([data], { type: 'application/json' })), download: `qzec-wallet-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  toast('Backup downloaded. Keep it private.');
}
function restoreWallet(j) {
  const st = j?.qzecBackup ? j.wallet : null;
  if (!st?.seed || !Array.isArray(st.notes)) throw new Error('missing wallet data');
  const w = new Wallet(st);
  const cur = wallet.balance().total;
  if (!confirm(`Replace this wallet with the backup (${w.address.slice(0, 12)}…, ${fmt(w.balance().total)} in notes)?${cur ? ` The current wallet holds ${fmt(cur)} and will be removed unless you back it up first.` : ''}`)) return;
  wallet = w;
  save();
  toast('Wallet restored');
  render();
}

async function showReceived(ctx, t) {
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
}
function receiveFlow() {
  sheet('Scan payment', (ctx) => scanInto(ctx.body, {
    hint: 'Hold steady. You can start at any frame, it finishes as soon as it has enough.',
    onCleanup: ctx.onCleanup,
    onText: (t) => showReceived(ctx, t),
  }));
}

// "Hold the phones together" sheet: reads from the other phone over NFC.
function nfcSheet(title, hint, onText, { rerender = true } = {}) {
  sheet(title, async (ctx) => {
    const bar = h('i');
    const status = h('div', { class: 'hint', style: { textAlign: 'center' } }, 'Ready');
    ctx.body.append(
      h('div', { class: 'nfc-pic' }, h('div', { class: 'nfc-ph' }), h('div', { class: 'nfc-waves' }, h('i'), h('i'), h('i')), h('div', { class: 'nfc-ph' })),
      h('p', { class: 'muted small', style: { textAlign: 'center' } }, hint),
      h('div', { class: 'prog' }, bar), status);
    let done = false;
    try {
      const stop = await nfcRead({
        onText: (t) => {
          if (done) return;
          done = true;
          stop();
          onText(t, ctx);
        },
        onProgress: (have, total) => {
          bar.style.width = Math.round((100 * have) / total) + '%';
          status.textContent = `Receiving… ${Math.round((100 * have) / total)}%`;
        },
        onError: (m) => {
          bar.style.width = '0%';
          status.textContent = m;
        },
      });
      ctx.onCleanup(stop);
      status.textContent = 'Hold the backs of the two phones together';
    } catch (e) {
      status.textContent = e.message || 'NFC is not available';
    }
  }, rerender ? render : undefined);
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

// ?mint=https://… in a shared link, or the app served by a mint server itself: connect automatically.
(async () => {
  const param = new URLSearchParams(location.search).get('mint');
  if (param) history.replaceState(null, '', location.pathname + location.hash);
  refreshMint();
  if (wallet.mint && wallet.s.notes.length) {
    if (param) {
      try {
        if (normalizeMintUrl(param) !== remote()) toast('This wallet already holds notes from another mint. Settle or withdraw them first.', true);
      } catch {
        /* ignore */
      }
    }
    return;
  }
  const candidates = param ? [param] : !wallet.mint && /^https:/.test(location.protocol) && !/github\.io$/.test(location.hostname) ? [location.origin + location.pathname.replace(/\/[^/]*$/, '')] : [];
  for (const c of candidates) {
    try {
      await connectRemote(c, { quiet: !param });
      if (param) go('wallet');
      return;
    } catch (e) {
      if (param) toast('Could not connect to that mint: ' + e.message, true);
    }
  }
})();

window.addEventListener('online', refreshMint);
setInterval(refreshMint, 5 * 60000);

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
