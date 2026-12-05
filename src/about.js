// About / landing page: what qzec is, how it works, what is real and what is simulated.
import { Mint, Wallet } from './core.js';
import { encodePayload, toFrames } from './codec.js';
import { AnimatedQR } from './qr.js';
import { h, icon } from './ui.js';

const REPO = 'https://github.com/clankerss/qzec';

// A real payment, created on the fly, so the hero QR is a genuine qzec code.
async function samplePayment() {
  const mint = Mint.create('Sample mint');
  const a = Wallet.create('A');
  const b = Wallet.create('B');
  a.setMint(mint.info());
  b.setMint(mint.info());
  a.finishDeposit(mint.deposit(a.depositRequest(50000)));
  const pay = a.pay(12000, b.address);
  return toFrames(await encodePayload(pay));
}

function step(n, title, text) {
  return h('div', { class: 'ab-step' }, h('div', { class: 'ab-n' }, n), h('div', {}, h('h4', {}, title), h('p', {}, text)));
}
function faq(q, a) {
  return h('details', { class: 'ab-faq' }, h('summary', {}, q), h('p', {}, a));
}

export function renderAbout(box, go) {
  const qr = h('canvas');
  const frameLbl = h('div', { class: 'ab-cap' }, 'Building a real payment…');
  let anim = null;
  let alive = true;
  samplePayment().then((frames) => {
    if (!alive) return;
    anim = new AnimatedQR(qr, frames, { fps: 5, size: 150, onFrame: (i, n) => (frameLbl.textContent = `frame ${i + 1} of ${n}`) });
    anim.start();
  });

  const hero = h('section', { class: 'ab-hero' },
    h('div', { class: 'ab-copy' },
      h('span', { class: 'chip pq' }, icon('atom'), 'Quantum-safe transfers'),
      h('h1', {}, 'Cash for Zcash.', h('br'), 'No internet needed.'),
      h('p', { class: 'ab-lead' }, 'qzec lets two phones pay each other in ZEC with nothing but a screen and a camera. The payment travels as an animated QR code, the receiver checks it fully offline, and every transfer is signed with a post-quantum signature too.'),
      h('div', { class: 'row wrap' },
        h('button', { class: 'btn primary', onclick: () => go('demo') }, icon('play'), 'Watch the demo'),
        h('button', { class: 'btn', onclick: () => go('wallet') }, icon('wallet'), 'Open the wallet'),
        h('a', { class: 'btn ghost', href: REPO, target: '_blank', rel: 'noopener' }, 'Source code'))),
    h('div', { class: 'ab-pic', 'aria-label': 'One phone shows an animated QR payment, the other verifies it offline' },
      h('div', { class: 'ab-phone' },
        h('div', { class: 'ab-ph-top' }, h('b', {}, 'Alice'), h('span', { class: 'chip ok' }, icon('plane'), 'offline')),
        h('div', { class: 'ab-qr' }, qr),
        frameLbl,
        h('div', { class: 'ab-amt' }, 'Pay 0.12 ZEC')),
      h('div', { class: 'ab-beam' }, h('i'), h('i'), h('i')),
      h('div', { class: 'ab-phone' },
        h('div', { class: 'ab-ph-top' }, h('b', {}, 'Bob'), h('span', { class: 'chip ok' }, icon('plane'), 'offline')),
        h('div', { class: 'ab-ok' }, icon('check')),
        h('div', { class: 'ab-amt' }, '+0.12 ZEC'),
        h('div', { class: 'ab-checks' },
          h('div', {}, h('span', { class: 'ok' }, '✓'), ' Mint proof'),
          h('div', {}, h('span', { class: 'ok' }, '✓'), ' Schnorr'),
          h('div', {}, h('span', { class: 'pqc' }, '✓'), ' ML-DSA-44')))));

  const how = h('section', { class: 'ab-sec' },
    h('h2', {}, 'How a payment works'),
    h('div', { class: 'ab-steps' },
      step(1, 'Get notes from a mint', 'A mint (a shop, a community organizer) holds ZEC and gives you ecash notes. It signs them blindly, so it cannot tell later which note was yours.'),
      step(2, 'Notes are locked to you', 'Each note is locked to your qz1 address. A copy of the note is useless to anyone else.'),
      step(3, 'Pay with a QR loop', 'To pay, your phone signs the notes over to the receiver\'s address and plays them as an animated QR code, about 20 frames.'),
      step(4, 'Verified with no signal', 'The receiver checks the mint\'s proof and both signatures right away, in airplane mode. Later, either of you can settle with the mint to make it final.')));

  const quantum = h('section', { class: 'ab-sec ab-q' },
    h('div', {},
      h('h2', {}, 'Why "quantum-safe"?'),
      h('p', {}, 'Almost every crypto wallet today signs with elliptic-curve keys. A large enough quantum computer could work out the private key from the public one and sign in your name.'),
      h('p', {}, 'qzec signs every transfer twice: once with Schnorr (classic) and once with ML-DSA-44, the lattice-based signature standardized by NIST as FIPS 204. A transfer counts only if both signatures are valid. Your qz1 address is a hash of both public keys, so an attacker cannot swap one out.'),
      h('p', { class: 'muted small' }, 'The demo shows this: an attacker who has cracked Alice\'s classic key forges a transfer. The Schnorr signature checks out, the ML-DSA-44 signature does not, and the mint refuses it.')),
    h('div', { class: 'ab-sig' },
      h('div', { class: 'ab-sigrow' }, h('span', {}, 'Schnorr signature'), h('b', {}, '64 bytes')),
      h('div', { class: 'ab-bar' }, h('i', { style: { width: '2.6%' } })),
      h('div', { class: 'ab-sigrow' }, h('span', {}, 'ML-DSA-44 signature'), h('b', {}, '2,420 bytes')),
      h('div', { class: 'ab-bar pq' }, h('i', { style: { width: '100%' } })),
      h('div', { class: 'ab-sigrow' }, h('span', {}, 'ML-DSA-44 public key'), h('b', {}, '1,312 bytes')),
      h('div', { class: 'ab-bar pq' }, h('i', { style: { width: '54%' } })),
      h('p', { class: 'tiny', style: { marginTop: '10px' } }, 'Post-quantum signatures are big. That is why payments travel as a QR loop instead of a single code.')));

  const status = [
    ['Ecash notes with offline proofs (Cashu-style BDHKE + DLEQ)', 'Working'],
    ['Hybrid Schnorr + ML-DSA-44 transfer signatures', 'Working'],
    ['Animated QR send and camera scan (any frames, any order)', 'Working'],
    ['Tap phones to pay over NFC (Android app)', 'New'],
    ['Double-spend caught at settlement, cheater named', 'Working'],
    ['Works offline after the first visit', 'Working'],
    ['Real ZEC deposits and withdrawals through an online mint', 'Beta'],
    ['Testnet mints (TAZ, free test coins)', 'Working'],
    ['Post-quantum blind signatures at the mint', 'Not yet'],
    ['Bluetooth mesh between phones', 'Not yet'],
  ];
  const real = h('section', { class: 'ab-sec' },
    h('h2', {}, 'What is real, what is not (yet)'),
    h('div', { class: 'ab-table' }, status.map(([what, st]) => h('div', { class: 'ab-tr' }, h('span', {}, what), h('span', { class: 'ab-st ' + (st === 'Working' ? 'w' : st === 'Testnet' || st === 'New' || st === 'Beta' ? 's' : 'n') }, st)))),
    h('div', { class: 'banner', style: { marginTop: '12px' } }, 'Mainnet is in beta with tiny limits: 0.01 ZEC per deposit and 0.1 ZEC for the whole mint. The mint holds the ZEC behind your notes until you withdraw, so only use amounts you are fine losing. Testnet mints (TAZ, no value) stay open for trying things out.'));

  const faqs = h('section', { class: 'ab-sec' },
    h('h2', {}, 'Questions'),
    faq('Can someone spend the same notes twice?', 'Offline, nobody can stop it, exactly like a bad cheque. Both receivers see a valid payment. But when they settle, the mint accepts the first claim, rejects the second, and keeps both transfers signed by the cheater as proof. Keep offline amounts small, like cash in a pocket.'),
    faq('Who holds the money?', 'The mint does. Anyone can run a mint from the qzec source code, and each mint shows how much it holds on-chain next to how much ecash it has issued. That is the trade-off of ecash: you trust your mint to honour its notes, and in return payments are instant and work offline.'),
    faq('Can the mint see who pays whom?', 'Partly. Notes are signed blindly, so the mint cannot link a deposit to the notes that come back. But when notes are settled, the mint sees the qz1 addresses they passed through, because that is how it catches double-spends. Addresses are not tied to names, and you can make a fresh wallet any time.'),
    faq('QR, NFC or Bluetooth?', 'QR works on every phone, iPhone included, with no pairing, and the receiver can start at any frame. In the Android app you can also just tap two phones together: the payment moves over NFC in about a second. iPhones cannot act as an NFC card for other apps, so iPhone users pay by QR. Bluetooth is on the list.'),
    faq('Is any part of it still not quantum-safe?', 'Yes. The mint\'s blind signatures on the notes use secp256k1. There is no standardized post-quantum blind signature yet. Transfers between people are the part that is protected today.'),
    faq('Is it open source?', h('span', {}, 'Yes. Code, tests and build scripts are on ', h('a', { href: REPO, target: '_blank', rel: 'noopener' }, 'GitHub'), '.')));

  const foot = h('footer', { class: 'ab-foot' },
    h('div', { class: 'row wrap' },
      h('button', { class: 'btn primary', onclick: () => go('demo') }, icon('play'), 'Watch the demo'),
      h('a', { class: 'btn', href: REPO, target: '_blank', rel: 'noopener' }, 'GitHub'),
      h('a', { class: 'btn', href: REPO + '/releases/latest', target: '_blank', rel: 'noopener' }, 'Android APK')),
    h('p', { class: 'tiny' }, 'qzec is an independent open-source experiment, not affiliated with the Zcash Foundation or Electric Coin Co. Early software: mainnet is a small beta.'));

  box.append(hero, how, quantum, real, faqs, foot);
  return () => {
    alive = false;
    anim?.stop();
  };
}
