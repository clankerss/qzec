# qzec (web)

**Offline Zcash cash, with quantum-safe transfers.** Pay ZEC phone to phone with animated QR codes. No internet needed after the first visit.

> Demo software. Deposits and withdrawals are **simulated** and the mint is custodial. Do not use real funds.

## Get it

- **Web app (works offline after first open):** https://clankerss.github.io/qzec/ - on your phone, open it and choose *Add to Home Screen*.
- **Android APK:** [Releases](../../releases/latest) → download `qzec.apk`.

Both are built automatically by GitHub Actions on every push to `main`.

## Try it

- **Demo tab:** a mint and three simulated phones (Alice, Bob, Citra) running the real code. One click runs the whole story: deposit, offline payment, offline verification, a double-spend, a quantum attack, and settlement.
- **Real phones (2 or 3):**
  1. Device A: **Mint** → *Make this device a mint* → *Show mint code*.
  2. Other phones: **Wallet** → *Scan mint code*.
  3. Payer: **Wallet** → *Add ZEC* (demo deposit). Show the request to the mint, then scan its answer.
  4. Receiver: **Receive** shows an address code. Payer: **Pay** → *Scan* the address, enter an amount, *Create payment*.
  5. Receiver: **Receive** → *Scan payment*. It verifies offline (airplane mode is fine).
  6. Later, receiver: **Wallet** → *Settle* with the mint to make it final.

The camera needs HTTPS (or `localhost`). Every scan screen also has a *Paste the code* fallback.

## How it works

| Piece | What it does |
|---|---|
| Ecash notes | Cashu-style blind signatures (BDHKE on secp256k1) with DLEQ proofs, so anyone can check a note offline. Passes the Cashu NUT-00 test vectors. |
| Destination lock | Each note is locked to a `qz1…` address. To pay, the owner signs a transfer of the notes to the receiver's address. Relays and onlookers can't redirect it. |
| Quantum-safe transfers | Every transfer carries **two** signatures: Schnorr (classic) and **ML-DSA-44** (NIST FIPS 204, post-quantum). Both must verify. A `qz1` address is a hash of both public keys. |
| Offline transport | Payment → JSON → deflate → base64url → split into ~20 animated QR frames (about 8 KB for a typical payment). |
| Double-spend | Can't be prevented offline. At settlement the mint finds two transfers of the same note signed by the same owner, rejects the second, and keeps both signatures as proof of who cheated. |
| Offline app | PWA with a service worker: open once, then it works in airplane mode. |

### Honest limits
- The mint's blind signatures are still classic secp256k1. There is no standard post-quantum blind signature yet.
- No change offline (like cash). Notes come in a 1, 2, 4, 8… ladder so most amounts can be paid exactly. Settle to re-split.
- Wallet keys live in the browser's localStorage.
- Next steps: real ZEC deposits/withdrawals (lightwalletd, Orchard) and an Android build with Bluetooth mesh.

## Develop

```bash
npm install
npm test        # crypto + protocol tests (Cashu vectors, double-spend, tampering, QR round trip)
npm run build   # outputs dist/
cd dist && python3 -m http.server 8080
```

Deploy `dist/` to any static host with HTTPS (Vercel, Netlify, GitHub Pages, Cloudflare Pages).

| File | Role |
|---|---|
| `src/crypto.js` | hash_to_curve, BDHKE, DLEQ, hybrid Schnorr + ML-DSA identity |
| `src/core.js` | notes, transfer bundles, Mint, Wallet |
| `src/codec.js` | payload encoding and animated QR framing |
| `src/qr.js` | QR drawing and camera scanning |
| `src/app.js`, `src/ui.js` | the app |
| `src/demo.js` | the 3-phone simulator |

Libraries: `@noble/curves`, `@noble/hashes`, `@noble/post-quantum`, `qrcode-generator`, `jsqr`.
