# Run a qzec mint on Railway (testnet)

A mint is a small server that holds ZEC in its own Zcash wallet, issues ecash notes when people deposit, settles notes, and pays withdrawals on-chain. This guide runs one on **Zcash testnet** (TAZ test coins, no value).

The server is this repo's `Dockerfile`: a Node app plus [zcash-devtool](https://github.com/zcash/zcash-devtool), the Zcash core team's command-line light wallet. It syncs through a public lightwalletd server (zec.rocks by default).

## 1. Create the service

1. On railway.com: **New Project → Deploy from GitHub repo →** pick `qzec`.
2. Railway finds `railway.json` and builds the `Dockerfile`. **The first build takes about 15-30 minutes** because it compiles the Zcash wallet from source. Later builds reuse the cache.

## 2. Add a volume (required)

The mint's keys, its Zcash wallet and its records must survive restarts.

- In the service, add a **Volume** with mount path **`/data`**.
- Keep the service at **1 replica**. Two copies of a mint would corrupt its records.

## 3. Set variables

| Variable | Value |
|---|---|
| `NETWORK` | `test` |
| `MINT_NAME` | e.g. `qzec testnet mint` |
| `ADMIN_TOKEN` | a long random string (for `/api/admin`) |
| `PUBLIC_URL` | your Railway domain, e.g. `https://qzec-mint.up.railway.app` |

Optional: `MAX_DEPOSIT_UNITS` (default 1000000 = 10 TAZ), `WITHDRAW_FEE_UNITS` (default 20 = 0.0002), `SYNC_INTERVAL_SEC` (default 60), `LIGHTWALLETD` (default `zecrocks`, or `host:port`). 1 unit = 0.00001 ZEC.

Then **Settings → Networking → Generate Domain**.

## 4. Check it started

Open the deploy logs. You should see:

```
qzec mint "qzec testnet mint" (00…) on testnet, backend zcash-devtool, port 8080, data /data
created a new mint wallet
```

`https://<your-domain>/api/health` should answer `{"ok":true,"synced":true}` once the first sync is done (a few minutes).

## 5. Back up the mint (do this now)

Two things must never be lost. Open a shell on the service (Railway CLI: `railway ssh`) and save them somewhere private:

```bash
# the mint wallet's 24 words (controls the deposited coins)
zcash-devtool wallet -w /data/wallet display-mnemonic -i /data/wallet-identity.txt --enable

# the mint's signing seed and records (controls every ecash note)
cat /data/state.json
```

To restore the wallet on a new server, set `WALLET_MNEMONIC` (the 24 words) and `WALLET_BIRTHDAY` (a block height from before the first deposit) before the first start, and put `state.json` back in `/data`.

## 6. Use it

- Open `https://<your-domain>/`. The mint also serves the qzec app and connects to itself automatically.
- Or share the GitHub Pages app with your mint preselected: `https://clankerss.github.io/qzec/?mint=https://<your-domain>`
- **Deposit:** Wallet → Deposit → pay the QR with a testnet wallet (for example Zingo PC, which supports testnet). The memo in the QR is required, it tells the mint which deposit it is. After one confirmation the notes arrive.
- **Withdraw:** Wallet → Withdraw → a `utest1…` address.
- **Status:** `curl -H "Authorization: Bearer $ADMIN_TOKEN" https://<your-domain>/api/admin`

## How deposits and withdrawals work

- `POST /api/deposit/quote` creates a deposit with a unique memo `qzec:<id>` and a ZIP-321 payment link.
- Every minute the mint syncs and looks for a mined payment with that memo and at least that amount. Then the wallet collects its notes once (`POST /api/deposit/:id/issue`, safe to retry).
- `POST /api/claim` settles notes. For a withdrawal the mint first checks it has enough confirmed coins, writes a journal entry, sends the transaction, then records the notes as spent. If the server dies mid-way, the journal makes sure those notes can never be paid out twice.
- Resending the same claim (lost connection) returns the stored answer instead of doing it again.

## Before mainnet

Do not switch `NETWORK` to `main` until the testnet mint has run for a while without problems, the code has had a security review, and you have thought about the legal side of holding other people's money.
