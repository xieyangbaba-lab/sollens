#!/usr/bin/env node
import { fetchLatestLiveTransaction, fetchTransaction, fetchWalletSnapshot } from './rpc.js';
import {
  analyzeTransaction,
  analyzeWallet,
  getSampleHighRiskTx,
  getSampleWalletAudit,
} from './analyzer.js';

function parseArgs(argv) {
  const positional = [];
  const flags = { network: 'devnet', json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') {
      flags.json = true;
    } else if (arg === '--network' && argv[i + 1]) {
      flags.network = argv[++i];
    } else {
      positional.push(arg);
    }
  }
  return { command: positional[0] || 'help', target: positional[1], flags };
}

function printTxReport(report) {
  console.log('\n============================================================');
  console.log(`SolLens Transaction Audit  [${report.grade} | Score: ${report.riskScore}/100]`);
  console.log('============================================================');
  console.log(`Signature : ${report.signature}`);
  console.log(`Network   : ${report.network}${report.simulated ? ' (SIMULATED AUDIT CASE)' : ''}`);
  console.log(`Slot/Ver  : ${report.slot ?? 'N/A'} | v${report.version} | Status: ${report.status.toUpperCase()}`);
  console.log(`Fee / CU  : ${report.feeSol} SOL (${report.feeLamports} lamports) | CU: ${report.computeUnitsConsumed ?? 'N/A'}`);

  console.log('\n--- Security & Efficiency Findings ---');
  if (report.findings.length === 0) {
    console.log('  [OK] No risk flags triggered.');
  } else {
    for (const f of report.findings) {
      console.log(`  [${f.severity.toUpperCase()}] ${f.id}: ${f.title}`);
      console.log(`         ${f.detail}`);
    }
  }

  console.log(`\n--- Instructions (${report.instructions.length}) ---`);
  for (const ix of report.instructions) {
    const prefix = ix.isInner ? '  [CPI]' : '  [TOP]';
    const badge = ix.verified ? 'VERIFIED' : 'UNVERIFIED';
    console.log(`${prefix} #${ix.index} ${ix.programName} (${badge}) -> ${ix.type}`);
  }

  if (report.solChanges.length > 0) {
    console.log('\n--- SOL Balance Diffs ---');
    for (const c of report.solChanges.slice(0, 6)) {
      const sign = c.deltaSol > 0 ? '+' : '';
      console.log(`  ${c.account}: ${sign}${c.deltaSol} SOL (${c.beforeSol} -> ${c.afterSol})`);
    }
  }
  console.log('');
}

function printWalletReport(report) {
  console.log('\n============================================================');
  console.log(`SolLens Wallet Hygiene Scan  [${report.grade} | Score: ${report.hygieneScore}/100]`);
  console.log('============================================================');
  console.log(`Address   : ${report.address}`);
  console.log(`Network   : ${report.network}${report.simulated ? ' (SIMULATED AUDIT CASE)' : ''}`);
  console.log(`SOL Bal   : ${report.solBalance} SOL`);
  console.log(`Tokens    : ${report.totalTokenAccounts} accounts (${report.emptyAccountCount} empty)`);
  console.log(`Rent Lock : ${report.reclaimableRentSol} SOL reclaimable`);
  console.log(`Delegates : ${report.activeDelegateCount} active approval(s)`);

  console.log('\n--- Findings ---');
  if (report.findings.length === 0) {
    console.log('  [OK] Wallet hygiene is clean.');
  } else {
    for (const f of report.findings) {
      console.log(`  [${f.severity.toUpperCase()}] ${f.title} — ${f.detail}`);
    }
  }
  console.log('');
}

async function main() {
  const { command, target, flags } = parseArgs(process.argv.slice(2));

  if (command === 'live') {
    const live = await fetchLatestLiveTransaction(flags.network);
    const report = analyzeTransaction(live.transaction, { network: live.network });
    if (flags.json) console.log(JSON.stringify(report, null, 2));
    else printTxReport(report);
    return;
  }

  if (command === 'tx') {
    if (!target) throw new Error('Usage: node src/cli.js tx <signature> [--network devnet|mainnet]');
    const fetched = await fetchTransaction(target, flags.network);
    const report = analyzeTransaction(fetched.transaction, { network: fetched.network });
    if (flags.json) console.log(JSON.stringify(report, null, 2));
    else printTxReport(report);
    return;
  }

  if (command === 'wallet') {
    if (!target) throw new Error('Usage: node src/cli.js wallet <address> [--network devnet|mainnet]');
    const snapshot = await fetchWalletSnapshot(target, flags.network);
    const report = analyzeWallet(snapshot);
    if (flags.json) console.log(JSON.stringify(report, null, 2));
    else printWalletReport(report);
    return;
  }

  if (command === 'demo-risk') {
    const txReport = analyzeTransaction(getSampleHighRiskTx(), { simulated: true, network: 'devnet-simulation' });
    const walletReport = analyzeWallet(getSampleWalletAudit());
    if (flags.json) {
      console.log(JSON.stringify({ txReport, walletReport }, null, 2));
    } else {
      printTxReport(txReport);
      printWalletReport(walletReport);
    }
    return;
  }

  console.log(`SolLens CLI
Usage:
  node src/cli.js live [--network devnet|mainnet] [--json]
  node src/cli.js tx <signature> [--network devnet|mainnet] [--json]
  node src/cli.js wallet <address> [--network devnet|mainnet] [--json]
  node src/cli.js demo-risk [--json]`);
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
