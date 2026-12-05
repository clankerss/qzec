# Run a qzec mint on Railway

A mint is a small server that holds ZEC in its own Zcash wallet, issues ecash notes when people deposit, settles notes, and pays withdrawals on-chain. Steps 1-6 run one on **Zcash testnet** (TAZ test coins, no value). For real ZEC, read [Mainnet beta](#mainnet-beta) at the end: it is a separate service with its own volume.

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

Optional: `MAX_DEPOSIT_UNITS` (default 1000000 = 10 TAZ), `MAX_OUTSTANDING_UNITS`, `MIN_CONF_MINUTES` (default 0 on testnet), `WITHDRAW_FEE_UNITS` (default 20 = 0.0002), `SYNC_INTERVAL_SEC` (default 60), `LIGHTWALLETD` (default `zecrocks`, or `host:port`). 1 unit = 0.00001 ZEC.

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

## Mainnet beta

Real ZEC means real responsibility: you hold other people's money until they withdraw. The server has guard rails for this, and they switch on by themselves with `NETWORK=main`.

### What changes on mainnet

| Guard rail | Mainnet default | Variable |
|---|---|---|
| Max per deposit | 1000 units = **0.01 ZEC** | `MAX_DEPOSIT_UNITS` |
| Max ecash for the whole mint (incl. open deposits) | 10000 units = **0.1 ZEC** | `MAX_OUTSTANDING_UNITS` |
| Deposit must be this old on-chain before notes are issued | **15 minutes** (about 12 blocks) | `MIN_CONF_MINUTES` |
| Users must tick the beta terms before the first deposit | on | always on for mainnet |
| Automatic safety stop: if on-chain ZEC < ecash issued, withdrawals pause | on | - |
| Refuses to start on a volume that belongs to the other network | on | - |

### Set it up

1. **New service, new volume.** In the same Railway project: **New → GitHub Repo → qzec** again. Add a **new** volume at `/data`. Never point a mainnet service at the testnet volume (the server will refuse to start if you do).
2. Variables:

| Variable | Value |
|---|---|
| `NETWORK` | `main` |
| `MINT_NAME` | e.g. `qzec mint (beta)` |
| `ADMIN_TOKEN` | a **new** long random string, not the testnet one |
| `PUBLIC_URL` | the new domain |

3. Generate a domain, wait for `/api/health` to say `"synced":true`.
4. **Back up immediately**, before anyone deposits (same commands as step 5). Store the 24 words and `state.json` offline, in two places. Whoever has them controls the coins and every note.
5. Test it yourself first: deposit 0.001 ZEC, pay it to a second wallet, settle, withdraw. Check the withdrawal txid on a block explorer.
6. Only then share the link.

### Fund the network fees

Each withdrawal pays a network fee of about 0.0001 ZEC, and the user pays 0.0002 ZEC (`WITHDRAW_FEE_UNITS=20`) to cover it, so the mint slowly gains a little. To be safe from the start, send the mint's address 0.001 ZEC of your own (no memo). It just sits there as a buffer.

### Emergency switch

Pause deposits, withdrawals or both, with a short reason the app shows to users:

```bash
curl -X POST https://<domain>/api/admin/pause \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "content-type: application/json" \
  -d '{"deposits": true, "withdrawals": true, "reason": "maintenance"}'

# back to normal
curl -X POST https://<domain>/api/admin/pause \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "content-type: application/json" \
  -d '{"deposits": false, "withdrawals": false}'
```

The pause is saved on the volume and survives restarts. You can also set `PAUSE_DEPOSITS=1` or `PAUSE_WITHDRAWALS=1` as variables. Offline payments between users keep working while paused, and notes are never lost.

If the automatic safety stop fires (log line `ALERT solvency`), do not just unpause. Compare `/api/admin` (ecash issued) with the wallet balance, find out why, and only unpause when the on-chain balance covers the ecash again.

### Watch it

- `curl -H "Authorization: Bearer $ADMIN_TOKEN" https://<domain>/api/admin` once a day: on-chain balance must be at least ecash issued.
- Set up an uptime check (for example UptimeRobot, free) on `https://<domain>/api/health`.
- Read the deploy logs after each withdrawal for a while.

### Raising the limits later

Only raise `MAX_DEPOSIT_UNITS` and `MAX_OUTSTANDING_UNITS` slowly, after weeks without problems and after an outside security review. Remember the honest limits: the mint is custodial, its blind signatures are classic secp256k1, and the server holds a hot wallet.

### Legal

Holding and transferring other people's money can be regulated where you live (in Indonesia, for example, OJK and Bappebti rules on crypto assets). This guide is not legal advice; check before you grow beyond a small beta among people you know.
