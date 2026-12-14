# SolLens

**Zero-dependency Solana Transaction Inspector, Security Risk Auditor & Wallet Rent Scanner (CLI + Web UI).**

Built as an open-source developer tool during **Superteam Vietnam Build Station: Winter Challenge**.

- **Live Web Demo (GitHub Pages):** https://xieyangbaba-lab.github.io/sollens/
- **Repository:** https://github.com/xieyangbaba-lab/sollens

---

## Why SolLens?

When inspecting raw Solana transactions or auditing wallet hygiene during rapid prototyping, developers often have to stitch together block explorers, CLI scripts, and mental checklists to catch dangerous instructions like SPL token `approveChecked` delegations, `setAuthority` changes, unexpected `closeAccount` rent drains, or locked rent across empty token accounts.

**SolLens** packs deterministic transaction auditing, compute/fee telemetry, and SPL/Token-2022 wallet hygiene scanning into a zero-dependency Node.js + ES Module toolkit that runs locally or directly in the browser.

---

## Features

- **Transaction X-Ray & 8 Deterministic Audit Rules**
  - Detects `SPL_DELEGATE_APPROVE`, `AUTHORITY_CHANGE`, `ACCOUNT_CLOSURE`, `UNVERIFIED_PROGRAM`, `EXECUTION_FAILURE`, `HIGH_COMPUTE_USAGE`, `ELEVATED_FEE`, and `V0_ALT_USAGE`.
  - Resolves versioned **v0 Address Lookup Tables (ALT)** (`maxSupportedTransactionVersion: 0`) and inner CPI calls.
  - Computes SOL & SPL Token balance diffs and outputs a `0–100` Safety Score.
- **Wallet Health & Rent Scanner**
  - Queries both **SPL Token** and **Token-2022** accounts via `getTokenAccountsByOwner`.
  - Flags active third-party delegate approvals and calculates exact reclaimable SOL locked in empty accounts (`0.00203928 SOL` per empty ATA).
- **Resilient JSON-RPC Client**
  - Pure `fetch` client with jittered exponential backoff for HTTP `429` / `503` rate limits and skipped-slot fallback when scanning live blocks.
- **Dual Mode (CLI + Web Dashboard)**
  - Run locally with `node src/server.js` or use the static browser dashboard directly via GitHub Pages.

---

## Quickstart

Requires **Node.js 18+** (zero external `npm` dependencies).

```bash
# 1. Start the Web Dashboard (http://127.0.0.1:3000)
npm start

# 2. Run the CLI against a real live Solana Devnet transaction
node src/cli.js live --network devnet

# 3. Inspect a specific transaction or wallet
node src/cli.js tx <SIGNATURE> --network devnet
node src/cli.js wallet <WALLET_ADDRESS> --network devnet

# 4. Run the simulated high-risk audit showcase
node src/cli.js demo-risk

# 5. Run unit tests (and optional live Devnet RPC integration test)
npm test
SOLLENS_LIVE_TEST=1 npm test
```

---

## Architecture

```text
sollens/
├── index.html          # Dual-mode dark UI (Node API or direct browser JSON-RPC)
├── src/
│   ├── programs.js     # Verified Solana program registry
│   ├── rpc.js          # Zero-dependency JSON-RPC client with 429 exponential backoff
│   ├── analyzer.js     # Deterministic tx risk engine & wallet rent/delegate scanner
│   ├── server.js       # Local HTTP server & REST endpoints
│   └── cli.js          # Terminal inspector CLI
└── test/
    └── analyzer.test.js
```

---

## Key Engineering Learnings

1. **Versioned v0/v1 Transactions Break Without Explicit Version Flags:** Modern Solana Devnet blocks already contain `v1` transactions alongside `v0` ALT transactions; RPC parsing fails with `-32015` unless `maxSupportedTransactionVersion: 1` is supplied, and dynamically loaded keys live in `meta.loadedAddresses`.
2. **Public RPC Rate Limits Need Jittered Backoff + Skipped-Slot Handling:** Scanning recent blocks for live transactions hits skipped slots (`-32007`/`-32009`) and `HTTP 429` bursts; handling both gracefully prevents noisy failures.
3. **Simulated vs. Live Separation Matters:** Clearly tagging simulated high-risk payloads (`simulated: true`) lets developers safely test drainer-pattern detection without confusing mock cases with live on-chain data.

---

## License

MIT
