import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveProgram } from '../src/programs.js';
import { rpcCall, fetchLatestLiveTransaction } from '../src/rpc.js';
import {
  analyzeTransaction,
  analyzeWallet,
  getSampleHighRiskTx,
  getSampleWalletAudit,
  TOKEN_ACCOUNT_RENT_SOL,
} from '../src/analyzer.js';

test('resolveProgram identifies verified programs and flags unknown ones', () => {
  const sys = resolveProgram('11111111111111111111111111111111');
  assert.equal(sys.verified, true);
  assert.equal(sys.name, 'System Program');

  const unknown = resolveProgram('UnknownProgram11111111111111111111111111111');
  assert.equal(unknown.verified, false);
  assert.equal(unknown.category, 'Unknown');
});

test('analyzeTransaction parses safe legacy transfer and computes SOL diffs', () => {
  const safeTx = {
    slot: 100,
    blockTime: 1700000000,
    transaction: {
      signatures: ['SAFE_SIG_1'],
      message: {
        accountKeys: [
          { pubkey: 'Signer1111111111111111111111111111111111111', signer: true, writable: true },
          { pubkey: 'Recipient1111111111111111111111111111111111', signer: false, writable: true },
        ],
        instructions: [
          {
            programId: '11111111111111111111111111111111',
            parsed: { type: 'transfer', info: { lamports: 100_000_000 } },
          },
        ],
      },
    },
    meta: {
      err: null,
      fee: 5000,
      computeUnitsConsumed: 150,
      preBalances: [1_000_000_000, 0],
      postBalances: [899_995_000, 100_000_000],
      logMessages: ['Program 11111111111111111111111111111111 success'],
    },
  };

  const report = analyzeTransaction(safeTx);
  assert.equal(report.grade, 'SAFE');
  assert.equal(report.riskScore, 100);
  assert.equal(report.solChanges.length, 2);
  assert.equal(report.solChanges[1].deltaSol, 0.1);
});

test('analyzeTransaction flags SPL approve, setAuthority, closeAccount, unverified program, elevated fee, and ALT v0', () => {
  const report = analyzeTransaction(getSampleHighRiskTx(), { simulated: true });
  const ids = new Set(report.findings.map((f) => f.id));

  assert.equal(report.grade, 'HIGH RISK');
  assert.ok(report.riskScore < 50);
  assert.ok(ids.has('SPL_DELEGATE_APPROVE'));
  assert.ok(ids.has('AUTHORITY_CHANGE'));
  assert.ok(ids.has('ACCOUNT_CLOSURE'));
  assert.ok(ids.has('UNVERIFIED_PROGRAM'));
  assert.ok(ids.has('ELEVATED_FEE'));
  assert.ok(ids.has('V0_ALT_USAGE'));
  assert.equal(report.altLoadedCount, 2);
  assert.equal(report.tokenChanges.length, 1);
});

test('analyzeTransaction diagnoses execution failure and high compute usage', () => {
  const failedTx = {
    slot: 200,
    transaction: {
      signatures: ['FAILED_SIG'],
      message: {
        accountKeys: [{ pubkey: 'Signer1', signer: true, writable: true }],
        instructions: [
          {
            programId: 'ComputeBudget111111111111111111111111111111',
            parsed: { type: 'setComputeUnitLimit', info: { units: 200_000 } },
          },
          { programId: '11111111111111111111111111111111', parsed: { type: 'transfer' } },
        ],
      },
    },
    meta: {
      err: { InstructionError: [1, { Custom: 6000 }] },
      fee: 5000,
      computeUnitsConsumed: 195_000,
      preBalances: [100_000],
      postBalances: [95_000],
      logMessages: ['Program log: Error Code: InsufficientCollateral. Error Message: Not enough collateral'],
    },
  };

  const report = analyzeTransaction(failedTx);
  const ids = new Set(report.findings.map((f) => f.id));
  assert.equal(report.status, 'failed');
  assert.ok(ids.has('EXECUTION_FAILURE'));
  assert.ok(ids.has('HIGH_COMPUTE_USAGE'));
  assert.match(report.errorSummary, /InsufficientCollateral/);
});

test('analyzeWallet calculates reclaimable rent and active delegate risk', () => {
  const report = analyzeWallet(getSampleWalletAudit());
  assert.equal(report.emptyAccountCount, 3);
  assert.equal(report.activeDelegateCount, 1);
  assert.equal(report.reclaimableRentSol, Number((3 * TOKEN_ACCOUNT_RENT_SOL).toFixed(6)));
  assert.equal(report.grade, 'HIGH RISK');
});

test('rpcCall retries on HTTP 429 and succeeds on retry', async () => {
  let calls = 0;
  const mockFetch = async () => {
    calls += 1;
    if (calls === 1) {
      return { status: 429, ok: false, headers: { get: () => null } };
    }
    return {
      status: 200,
      ok: true,
      json: async () => ({ jsonrpc: '2.0', id: 1, result: 123456 }),
    };
  };

  const res = await rpcCall('devnet', 'getSlot', [], {
    fetchImpl: mockFetch,
    baseDelayMs: 5,
    maxRetries: 2,
  });
  assert.equal(calls, 2);
  assert.equal(res.result, 123456);
  assert.equal(res.retries, 1);
});

test(
  'live Devnet RPC fetches and analyzes a real confirmed transaction',
  { skip: process.env.SOLLENS_LIVE_TEST !== '1' },
  async () => {
    const live = await fetchLatestLiveTransaction('devnet');
    const report = analyzeTransaction(live.transaction, { network: 'devnet' });
    assert.ok(report.signature && report.signature !== 'unknown');
    assert.ok(report.slot > 0);
    assert.ok(report.instructions.length > 0);
  }
);
