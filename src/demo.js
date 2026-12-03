// In-browser simulator: one mint and three phones running the real wallet/mint code.
import { schnorr } from '@noble/curves/secp256k1.js';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { Mint, Wallet, fmt, short, bundleMsg, bundleId, makeBundle, noteY, MINT_DEST, outputsHash } from './core.js';
import { bytesToHex, b64 } from './crypto.js';
import { encodePayload, toFrames } from './codec.js';
import { drawQR } from './qr.js';
import { h, icon } from './ui.js';

const PEOPLE = [
  { key: 'mint', name: 'Warung mint', role: 'mint · settles payments', color: '#f4b728' },
  { key: 'alice', name: 'Alice', role: 'buyer', color: '#7cc4ff' },
  { key: 'bob', name: 'Bob', role: 'coffee seller', color: '#8ef0b5' },
  { key: 'citra', name: 'Citra', role: 'bakery', color: '#ffa8d0' },
];

const STEPS = [
  'Alice deposits 0.5 ZEC at the mint and gets ecash notes',
  'Everyone switches to airplane mode',
  'Alice pays Bob 0.12 ZEC by animated QR',
  'Bob verifies it offline: mint proof + Schnorr + ML-DSA',
  'Alice cheats: pays Citra with the same notes',
  'Back online. A quantum attacker cracks Alice\'s classic key and tries to steal the notes',
  'Bob settles first and the money is final',
  'Citra settles: double-spend caught, Alice is named',
];

export function renderDemo(box) {
  let world;
  let running = false;
  let cancelled = false;
  let stepIdx = 0;
  let speed = 1;
  const timers = new Set();
  const sleep = (ms) => new Promise((res, rej) => {
    const t = setTimeout(() => {
      timers.delete(t);
      cancelled ? rej(new Error('cancelled')) : res();
    }, ms * speed);
    timers.add(t);
  });

  const cards = {};
  const stage = h('div', { class: 'stage' });
  for (const p of PEOPLE) {
    const el = {
      root: h('div', { class: 'phone' + (p.key === 'mint' ? ' mintp' : '') }),
      air: h('span', { class: 'chip ok air', style: { display: 'none' } }, icon('plane'), 'offline'),
      bal: h('div', { class: 'bal' }),
      sub: h('div', { class: 'sub' }),
      scr: h('div', { class: 'scr' }),
    };
    el.root.append(
      h('div', { class: 'ph' }, h('div', { class: 'av', style: { background: p.color } }, p.name[0]), h('div', { class: 'nm' }, p.name, h('small', {}, p.role)), el.air),
      el.bal, el.sub, el.scr);
    cards[p.key] = el;
    stage.append(el.root);
  }
  const stepsEl = h('div', {}, STEPS.map((s, i) => h('div', { class: 'step' }, h('span', { class: 'n' }, i + 1), h('span', {}, s))));
  const logEl = h('div', { class: 'log' });
  const inside = h('div', { class: 'kv' }, h('span', {}, 'Run the demo to see the numbers'), h('span', {}, ''));
  const runBtn = h('button', { class: 'btn primary', onclick: () => runAll() }, icon('play'), 'Run demo');
  const stepBtn = h('button', { class: 'btn', onclick: () => runNext() }, 'Next step');
  const resetBtn = h('button', { class: 'btn ghost', onclick: () => reset() }, 'Reset');
  const seg = h('div', { class: 'seg' }, [['Slow', 1.7], ['Normal', 1], ['Fast', 0.35]].map(([l, v]) => {
    const b = h('button', { class: v === 1 ? 'on' : '', onclick: () => {
      speed = v;
      [...seg.children].forEach((x) => x.classList.toggle('on', x === b));
    } }, l);
    return b;
  }));

  box.append(
    h('div', { class: 'demo-head' }, h('h2', {}, 'Offline ZEC, quantum-safe transfers'), seg, runBtn, stepBtn, resetBtn),
    h('p', { class: 'muted', style: { marginTop: '-4px' } }, 'Four simulated phones running the same code as the real app. Every signature and proof here is real.'),
    stage,
    h('div', { class: 'steps' },
      h('div', { class: 'card' }, h('h3', {}, 'Story'), stepsEl),
      h('div', {},
        h('div', { class: 'card' }, h('h3', {}, 'Inside the payment'), inside),
        h('div', { class: 'card' }, h('h3', {}, 'Event log'), logEl))));

  const log = (msg, kind = '') => logEl.prepend(h('div', { class: kind, html: msg }));
  const mark = (i, cls) => {
    [...stepsEl.children].forEach((s, k) => {
      if (k === i) s.className = 'step ' + cls;
    });
  };
  const active = (...keys) => PEOPLE.forEach((p) => cards[p.key].root.classList.toggle('act', keys.includes(p.key)));
  const air = (on) => PEOPLE.forEach((p) => (cards[p.key].air.style.display = on && p.key !== 'mint' ? '' : 'none'));
  const screen = (key, ...kids) => cards[key].scr.replaceChildren(...kids);

  function refresh() {
    const m = world.mint.stats();
    cards.mint.bal.replaceChildren(fmt(m.reserve), h('small', {}, 'ZEC reserve'));
    cards.mint.sub.textContent = `${m.spent} notes settled · ${m.cheats} cheats caught`;
    for (const k of ['alice', 'bob', 'citra']) {
      const b = world[k].balance();
      cards[k].bal.replaceChildren(fmt(b.total), h('small', {}, 'ZEC'));
      cards[k].sub.textContent = b.offline ? `${fmt(b.offline)} received offline, not settled` : b.total ? 'all settled' : 'empty';
    }
  }

  function reset() {
    cancelled = true;
    timers.forEach(clearTimeout);
    timers.clear();
    running = false;
    cancelled = false;
    stepIdx = 0;
    const mint = Mint.create('Warung mint');
    const mk = (n) => {
      const w = Wallet.create(n);
      w.setMint(mint.info());
      return w;
    };
    world = { mint, alice: mk('Alice'), bob: mk('Bob'), citra: mk('Citra'), mallory: mk('Mallory') };
    [...stepsEl.children].forEach((s) => (s.className = 'step'));
    logEl.replaceChildren();
    air(false);
    active();
    for (const p of PEOPLE) screen(p.key, h('span', {}, p.key === 'mint' ? 'Ready' : short(world[p.key]?.address)));
    inside.replaceChildren(h('span', {}, 'Run the demo to see the numbers'), h('span', {}, ''));
    runBtn.disabled = false;
    stepBtn.disabled = false;
    refresh();
  }

  // Play a payload's real QR frames on one phone while another "scans".
  async function beam(from, to, obj, label) {
    const text = await encodePayload(obj);
    const frames = toFrames(text);
    const cv = h('canvas');
    const prog = h('div', {}, 'Scanning…');
    screen(from, h('div', {}, cv, h('div', { class: 'tiny', style: { marginTop: '4px' } }, label)));
    screen(to, h('div', {}, icon('scan', ''), prog));
    cards[to].scr.querySelector('svg').style.cssText = 'width:34px;height:34px;color:var(--gold)';
    for (let i = 0; i < frames.length; i++) {
      drawQR(cv, frames[i], { size: 130, quiet: 2 });
      prog.textContent = `Scanning… ${i + 1}/${frames.length}`;
      await sleep(110);
    }
    return { text, frames };
  }
  const checksView = (title, ok, lines) => h('div', {},
    h('div', { class: ok ? 'okbig' : 'badbig' }, title),
    ...lines.map(([c, t]) => h('div', { class: 'tiny', style: { color: c === 'x' ? 'var(--bad)' : c === 'pq' ? 'var(--pq)' : 'var(--ok)', marginTop: '3px' } }, (c === 'x' ? '✕ ' : '✓ ') + t)));

  let payBob = null;
  const SCRIPT = [
    async () => {
      const { alice, mint } = world;
      active('alice', 'mint');
      const req = alice.depositRequest(50000);
      screen('alice', h('div', {}, 'Deposit request', h('div', { class: 'tiny' }, `${req.outputs.length} blinded notes`)));
      screen('mint', h('div', {}, 'Signing blindly…', h('div', { class: 'tiny' }, 'The mint never sees the note secrets')));
      await sleep(900);
      alice.finishDeposit(mint.deposit(req));
      const b = alice.balance();
      screen('alice', checksView(`+${fmt(b.total)} ZEC`, true, [['ok', `${b.count} notes, each checked with a DLEQ proof`], ['ok', `can pay up to ${fmt(b.reach)} offline`]]));
      screen('mint', h('div', {}, `Issued ${b.count} notes`));
      log(`<b>Deposit</b> Alice gets ${b.count} notes worth ${fmt(b.total)} ZEC (simulated deposit)`, 'ok');
    },
    async () => {
      active('alice', 'bob', 'citra');
      air(true);
      for (const k of ['alice', 'bob', 'citra']) screen(k, h('div', {}, icon('plane'), h('div', {}, 'No internet')));
      PEOPLE.slice(1).forEach((p) => (cards[p.key].scr.querySelector('svg').style.cssText = 'width:30px;height:30px;color:var(--ok)'));
      log('<b>Airplane mode</b> Alice, Bob and Citra are offline from here on');
      await sleep(700);
    },
    async () => {
      const { alice, bob } = world;
      active('alice', 'bob');
      payBob = alice.pay(12000, bob.address, { cheat: true });
      const { text, frames } = await beam('alice', 'bob', payBob, 'Pay 0.12 ZEC to Bob');
      const bid = Object.keys(payBob.b)[0];
      inside.replaceChildren(
        h('span', {}, 'Notes in payment'), h('span', {}, payBob.notes.length),
        h('span', {}, 'Payment size'), h('span', {}, `${(text.length / 1024).toFixed(1)} KB encoded`),
        h('span', {}, 'Animated QR'), h('span', {}, `${frames.length} frames`),
        h('span', {}, 'Schnorr signature'), h('span', {}, '64 bytes'),
        h('span', {}, 'ML-DSA-44 signature'), h('span', {}, `${(payBob.b[bid].sig.q.length * 3) >> 2} bytes`),
        h('span', {}, 'ML-DSA-44 public key'), h('span', {}, `${(payBob.b[bid].from.qp.length * 3) >> 2} bytes`),
        h('span', {}, 'Transfer id'), h('span', { class: 'mono' }, bundleId(payBob.b[bid]).slice(0, 16) + '…'));
      log(`<b>Pay</b> Alice → Bob 0.12 ZEC, ${payBob.notes.length} notes in ${frames.length} QR frames`);
    },
    async () => {
      const { bob } = world;
      active('bob');
      const r = bob.receive(payBob);
      screen('bob', checksView(r.ok ? 'Verified offline' : 'Rejected', r.ok, r.ok ? [['ok', 'mint proof (DLEQ)'], ['ok', 'Schnorr signature'], ['pq', 'ML-DSA-44 signature'], ['ok', 'sent to Bob']] : [['x', r.reason]]));
      log('<b>Verified offline</b> Bob checks the mint proof, the Schnorr signature and the ML-DSA-44 signature', 'pq');
      await sleep(500);
    },
    async () => {
      const { alice, citra } = world;
      active('alice', 'citra');
      const p2 = alice.pay(12000, citra.address, { use: alice.lastPick });
      await beam('alice', 'citra', p2, 'Same notes, to Citra');
      const r = citra.receive(p2);
      screen('citra', checksView(r.ok ? 'Verified offline' : 'Rejected', r.ok, r.ok ? [['ok', 'looks valid too'], ['ok', 'offline, nobody can know yet']] : [['x', r.reason]]));
      screen('alice', h('div', {}, 'Paid twice with the same notes 😈'));
      log('<b>Cheat</b> Alice re-sends the same notes to Citra. Offline, Citra cannot tell. This is the honest limit of offline cash.', 'bad');
    },
    async () => {
      const { alice, mallory, mint } = world;
      air(false);
      active('mint');
      // Simulate a quantum computer: recover Alice's Schnorr key from her public key (here we just use it).
      const ys = payBob.notes.map((n) => noteY(n.p));
      const forged = { v: 1, from: { sp: bytesToHex(alice.id.sp), qp: b64(alice.id.qp) }, to: mallory.address, notes: [...ys].sort(), t: Date.now(), n: 'q', out: '' };
      const msg = bundleMsg(forged);
      forged.sig = { s: bytesToHex(schnorr.sign(msg, alice.id.ssk)), q: b64(ml_dsa44.sign(msg, mallory.id.qsk)) };
      const fid = bundleId(forged);
      const notes = payBob.notes.map((n) => ({ p: n.p, c: [fid] }));
      const outs = [];
      const claim = makeBundle(mallory.id, MINT_DEST, ys, outputsHash(outs));
      const resp = mint.claim({ type: 'claim', id: 'mallory', mint: mint.id, notes, b: { [fid]: forged }, claim, outputs: outs });
      screen('mint', checksView('Theft blocked', false, [['ok', 'classic signature valid (key was cracked)'], ['x', 'ML-DSA-44 signature invalid'], ['pq', 'post-quantum layer stops it']]));
      log(`<b>Quantum attack</b> Mallory forges Alice's Schnorr signature to move the notes to herself. Mint: ${resp.reason}.`, 'pq');
      await sleep(600);
    },
    async () => {
      const { bob, mint } = world;
      active('bob', 'mint');
      const r = bob.finishClaim(mint.claim(bob.claimRequest()));
      screen('bob', checksView(r.ok ? 'Settled ✓' : 'Rejected', r.ok, r.ok ? [['ok', `${fmt(r.amount)} ZEC is final`]] : [['x', r.reason]]));
      screen('mint', h('div', {}, `Settled ${fmt(r.amount)} ZEC for Bob`));
      log(`<b>Settle</b> Bob claims first: ${fmt(r.amount)} ZEC is now final`, 'ok');
      await sleep(400);
    },
    async () => {
      const { citra, mint, alice } = world;
      active('citra', 'mint');
      const r = citra.finishClaim(mint.claim(citra.claimRequest()));
      const cheater = r.bad?.find((b) => b.cheater)?.cheater;
      screen('citra', checksView('Rejected', false, [['x', 'double-spend'], ['x', `${fmt(r.lost)} ZEC removed`]]));
      screen('mint', checksView('Cheater caught', false, [['x', `${short(cheater)} = Alice`], ['ok', 'kept both signed transfers as proof']]));
      log(`<b>Double-spend caught</b> The mint holds two transfers of the same notes, both signed by ${cheater === alice.address ? 'Alice' : short(cheater)}. That is the proof.`, 'bad');
    },
  ];

  async function runNext() {
    if (running || stepIdx >= SCRIPT.length) return;
    running = true;
    runBtn.disabled = true;
    stepBtn.disabled = true;
    const i = stepIdx++;
    mark(i, 'now');
    try {
      await SCRIPT[i]();
      mark(i, 'done');
    } catch (e) {
      if (e.message === 'cancelled') return;
      mark(i, 'fail');
      log('<b>Error</b> ' + e.message, 'bad');
    }
    refresh();
    running = false;
    const more = stepIdx < SCRIPT.length;
    stepBtn.disabled = !more;
    runBtn.disabled = !more;
    if (!more) {
      active();
      runBtn.replaceChildren(icon('play'), 'Run demo again');
      runBtn.disabled = false;
    }
  }
  async function runAll() {
    if (stepIdx >= SCRIPT.length) reset();
    while (stepIdx < SCRIPT.length) {
      const before = stepIdx;
      await runNext();
      if (stepIdx === before) return;
      await sleep(650).catch(() => {});
      if (cancelled) return;
    }
  }

  reset();
  return () => {
    cancelled = true;
    timers.forEach(clearTimeout);
  };
}
