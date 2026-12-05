# qzec

![qzec: cash for Zcash, no internet needed](og.png)

**Offline Zcash cash, with quantum-safe transfers.** Pay ZEC phone to phone with animated QR codes. No internet needed after the first visit.

> Early software. **Mainnet is a small beta**: 0.01 ZEC per deposit, 0.1 ZEC for the whole mint, and the mint holds the ZEC behind your notes until you withdraw. Only use amounts you are fine losing. Testnet mints (TAZ, no value) stay open for trying it out. The built-in demo mint is simulated.

## Get it

- **Web app (works offline after first open):** https://clankerss.github.io/qzec/ - on your phone, open it and choose *Add to Home Screen*.
- **Android APK:** [Releases](../../releases/latest) → download `qzec.apk`.

Both are built automatically by GitHub Actions on every push to `main`.

## What's on the site

- **About** (first visit): what qzec is, how a payment works, why it is quantum-safe, what is real vs simulated, FAQ.
- **Demo**: one mint and three phones run the full story with the real code.
- **Wallet / Pay / Receive / Mint**: the working app.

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
| Offline transport | **QR:** payment → JSON → deflate → fountain-coded animated QR (about 8 KB, ~21 parts). The receiver can catch any ~21 frames in any order. **NFC (Android app):** tap phones; the payer's phone acts as an NFC card (Host Card Emulation) and the receiver reads it in about a second. |
| Double-spend | Can't be prevented offline. At settlement the mint finds two transfers of the same note signed by the same owner, rejects the second, and keeps both signatures as proof of who cheated. |
| Offline app | PWA with a service worker: open once, then it works in airplane mode. |

### Honest limits
- The mint's blind signatures are still classic secp256k1. There is no standard post-quantum blind signature yet.
- No change offline (like cash). Notes come in a 1, 2, 4, 8… ladder so most amounts can be paid exactly. Settle to re-split.
- Wallet keys live in the browser's localStorage.
- The mint is custodial: it holds the ZEC until you withdraw. Mainnet runs with tiny limits, a 15 minute confirmation wait, pause switches and an automatic stop if the on-chain balance ever falls below the ecash issued.
- Next steps: Bluetooth mesh between phones, and post-quantum blind signatures when a standard exists.

## Run a mint

A mint is a server with its own Zcash wallet: it issues notes for on-chain deposits and pays withdrawals. Anyone can run one. See **[DEPLOY.md](DEPLOY.md)** for Railway (testnet, plus a mainnet beta section), about 10 minutes of setup plus the first build.

```bash
npm run dev:mint   # local mint on a simulated chain, http://localhost:8080
```

| Endpoint | What it does |
|---|---|
| `GET /api/info` | mint keys, network, fees, on-chain balance vs ecash issued |
| `POST /api/deposit/quote` | a deposit address + unique memo + ZIP-321 link |
| `GET /api/deposit/:id` | waiting / paid / issued |
| `POST /api/deposit/:id/issue` | collect blind-signed notes for a paid deposit (safe to retry) |
| `POST /api/claim` | settle notes, optionally withdraw on-chain (idempotent) |
| `GET /api/admin` | operator status (Bearer `ADMIN_TOKEN`) |
| `POST /api/admin/pause` | pause or resume deposits and withdrawals (Bearer `ADMIN_TOKEN`) |

## Develop

```bash
npm install
npm test        # protocol tests + end-to-end mint server tests on a simulated chain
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
| `src/remote.js` | talking to an online mint |
| `src/fountain.js` | fountain-coded QR frames (Gaussian elimination decoder) |
| `src/nfc.js`, `android-extras/` | NFC tap-to-pay: JS bridge, Android plugin (reader mode + HCE card service), manifest patch |
| `server/` | the mint server (`index.js`), durable store, Zcash wallet backend (`zec.js`) |

Libraries: `@noble/curves`, `@noble/hashes`, `@noble/post-quantum`, `qrcode-generator`, `jsqr`.
