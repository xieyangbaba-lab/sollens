import { resolveProgram } from './programs.js';

export const LAMPORTS_PER_SOL = 1_000_000_000;
export const TOKEN_ACCOUNT_RENT_SOL = 0.00203928;

const SEVERITY_DEDUCTION = {
  high: 28,
  medium: 14,
  low: 5,
  info: 0,
};

function normalizeAccountKeys(message, meta) {
  const staticKeys = (message?.accountKeys || []).map((entry) =>
    typeof entry === 'string'
      ? { pubkey: entry, signer: false, writable: false, source: 'static' }
      : {
          pubkey: entry.pubkey,
          signer: Boolean(entry.signer),
          writable: Boolean(entry.writable),
          source: entry.source || 'static',
        }
  );

  const loadedWritable = (meta?.loadedAddresses?.writable || []).map((pubkey) => ({
    pubkey,
    signer: false,
    writable: true,
    source: 'lookupTable',
  }));

  const loadedReadonly = (meta?.loadedAddresses?.readonly || []).map((pubkey) => ({
    pubkey,
    signer: false,
    writable: false,
    source: 'lookupTable',
  }));

  return [...staticKeys, ...loadedWritable, ...loadedReadonly];
}

function summarizeInstruction(ix, isInner = false, parentIndex = null) {
  const program = resolveProgram(ix.programId);
  const parsedType = ix.parsed?.type || null;
  const parsedInfo = ix.parsed?.info || null;

  return {
    programId: ix.programId,
    programName: program.name,
    category: program.category,
    verified: program.verified,
    isInner,
    parentIndex,
    type: parsedType || (ix.data ? 'raw' : 'unknown'),
    info: parsedInfo,
    accountCount: Array.isArray(ix.accounts) ? ix.accounts.length : 0,
  };
}

function decodeFailureReason(err, logs = []) {
  if (!err) return null;
  const errStr = typeof err === 'string' ? err : JSON.stringify(err);
  const customMatch = errStr.match(/"Custom":(\d+)/);
  const anchorLog = logs.find((l) => /Error Code:|Error Message:|custom program error/i.test(l));
  if (anchorLog) return `${errStr} — ${anchorLog.replace(/^Program log:\s*/i, '')}`;
  if (customMatch) {
    const code = Number(customMatch[1]);
    if (code === 1) return `${errStr} (Insufficient funds / lamports)`;
    if (code === 6000) return `${errStr} (Common Anchor custom error #6000)`;
  }
  return errStr;
}

/**
 * Analyze a Solana jsonParsed transaction payload and run 8 deterministic audit rules.
 */
export function analyzeTransaction(txPayload, options = {}) {
  const tx = txPayload?.transaction ? txPayload : { transaction: txPayload, meta: txPayload?.meta };
  const message = tx.transaction?.message || {};
  const meta = tx.meta || {};
  const signature = tx.transaction?.signatures?.[0] || options.signature || 'unknown';
  const version = tx.version !== undefined && tx.version !== 'legacy' ? String(tx.version) : 'legacy';
  const logs = meta.logMessages || [];
  const accountKeys = normalizeAccountKeys(message, meta);

  const topInstructions = (message.instructions || []).map((ix, idx) => ({
    index: idx + 1,
    ...summarizeInstruction(ix, false, null),
  }));

  const innerInstructions = [];
  for (const group of meta.innerInstructions || []) {
    for (const innerIx of group.instructions || []) {
      innerInstructions.push({
        index: `${group.index + 1}.${innerInstructions.length + 1}`,
        ...summarizeInstruction(innerIx, true, group.index + 1),
      });
    }
  }

  const allInstructions = [...topInstructions, ...innerInstructions];

  // Parse ComputeBudget hints
  let computeUnitLimit = null;
  let computeUnitPriceMicroLamports = null;
  for (const ix of topInstructions) {
    if (ix.programId === 'ComputeBudget111111111111111111111111111111') {
      if (ix.type === 'setComputeUnitLimit' && ix.info?.units) {
        computeUnitLimit = Number(ix.info.units);
      } else if (ix.type === 'setComputeUnitPrice' && ix.info?.microLamports) {
        computeUnitPriceMicroLamports = Number(ix.info.microLamports);
      }
    }
  }

  // SOL balance changes
  const solChanges = [];
  const pre = meta.preBalances || [];
  const post = meta.postBalances || [];
  for (let i = 0; i < Math.min(accountKeys.length, pre.length, post.length); i++) {
    const deltaLamports = post[i] - pre[i];
    if (deltaLamports !== 0) {
      solChanges.push({
        account: accountKeys[i].pubkey,
        signer: accountKeys[i].signer,
        source: accountKeys[i].source,
        beforeSol: Number((pre[i] / LAMPORTS_PER_SOL).toFixed(9)),
        afterSol: Number((post[i] / LAMPORTS_PER_SOL).toFixed(9)),
        deltaSol: Number((deltaLamports / LAMPORTS_PER_SOL).toFixed(9)),
      });
    }
  }

  // SPL token balance changes
  const tokenMap = new Map();
  for (const item of meta.preTokenBalances || []) {
    const key = `${item.accountIndex}:${item.mint}`;
    tokenMap.set(key, {
      mint: item.mint,
      owner: item.owner || accountKeys[item.accountIndex]?.pubkey || 'unknown',
      before: Number(item.uiTokenAmount?.uiAmountString ?? item.uiTokenAmount?.uiAmount ?? 0),
      after: 0,
      decimals: item.uiTokenAmount?.decimals ?? 0,
    });
  }
  for (const item of meta.postTokenBalances || []) {
    const key = `${item.accountIndex}:${item.mint}`;
    const existing = tokenMap.get(key) || {
      mint: item.mint,
      owner: item.owner || accountKeys[item.accountIndex]?.pubkey || 'unknown',
      before: 0,
      after: 0,
      decimals: item.uiTokenAmount?.decimals ?? 0,
    };
    existing.after = Number(item.uiTokenAmount?.uiAmountString ?? item.uiTokenAmount?.uiAmount ?? 0);
    tokenMap.set(key, existing);
  }
  const tokenChanges = Array.from(tokenMap.values())
    .map((t) => ({ ...t, delta: Number((t.after - t.before).toFixed(Math.min(t.decimals, 9))) }))
    .filter((t) => t.delta !== 0 || t.after > 0);

  // Run 8 deterministic audit rules
  const findings = [];

  // 1. SPL_DELEGATE_APPROVE
  const approveIxs = allInstructions.filter((ix) => ix.type === 'approve' || ix.type === 'approveChecked');
  if (approveIxs.length > 0) {
    const details = approveIxs
      .map((ix) => {
        const amt = ix.info?.tokenAmount?.uiAmountString ?? ix.info?.amount ?? 'unknown';
        const delegate = ix.info?.delegate || 'unknown delegate';
        return `Delegate ${delegate} granted allowance (${amt})`;
      })
      .join('; ');
    findings.push({
      id: 'SPL_DELEGATE_APPROVE',
      severity: 'high',
      title: 'SPL Token Delegate Approval Detected',
      detail: details,
      recommendation: 'Verify the delegate address is intentional and revoke unused approvals immediately.',
    });
  }

  // 2. AUTHORITY_CHANGE
  const setAuthIxs = allInstructions.filter((ix) => ix.type === 'setAuthority');
  if (setAuthIxs.length > 0) {
    const details = setAuthIxs
      .map((ix) => `${ix.info?.authorityType || 'authority'} -> ${ix.info?.newAuthority || 'None (revoked)'}`)
      .join('; ');
    findings.push({
      id: 'AUTHORITY_CHANGE',
      severity: 'high',
      title: 'Account or Mint Authority Modification',
      detail: details,
      recommendation: 'Confirm ownership transfer or authority revocation; irreversible once signed.',
    });
  }

  // 3. ACCOUNT_CLOSURE
  const closeIxs = allInstructions.filter((ix) => ix.type === 'closeAccount');
  if (closeIxs.length > 0) {
    const dests = closeIxs.map((ix) => ix.info?.destination || 'unknown').join(', ');
    findings.push({
      id: 'ACCOUNT_CLOSURE',
      severity: 'medium',
      title: 'Token Account Closure & Rent Drain',
      detail: `Closes ${closeIxs.length} token account(s); reclaimed SOL rent sent to ${dests}.`,
      recommendation: 'Ensure destination wallet belongs to you before confirming rent sweep.',
    });
  }

  // 4. UNVERIFIED_PROGRAM
  const unverified = Array.from(new Set(allInstructions.filter((ix) => !ix.verified).map((ix) => ix.programId)));
  if (unverified.length > 0) {
    findings.push({
      id: 'UNVERIFIED_PROGRAM',
      severity: 'medium',
      title: `Invokes ${unverified.length} Unrecognized Program(s)`,
      detail: `Unverified program ID(s): ${unverified.join(', ')}`,
      recommendation: 'Inspect program verification status on Solscan/Explorer before trusting state mutations.',
    });
  }

  // 5. EXECUTION_FAILURE
  if (meta.err) {
    findings.push({
      id: 'EXECUTION_FAILURE',
      severity: 'medium',
      title: 'Transaction Execution Failed',
      detail: decodeFailureReason(meta.err, logs),
      recommendation: 'Check preflight simulation logs and required account permissions/balances.',
    });
  }

  // 6. HIGH_COMPUTE_USAGE
  const cuConsumed = meta.computeUnitsConsumed ?? null;
  if (cuConsumed !== null) {
    const limit = computeUnitLimit || 200_000 * Math.max(1, topInstructions.length);
    const ratio = cuConsumed / limit;
    if (cuConsumed > 400_000 || ratio > 0.8) {
      findings.push({
        id: 'HIGH_COMPUTE_USAGE',
        severity: 'low',
        title: 'High Compute Unit Utilization',
        detail: `Consumed ${cuConsumed.toLocaleString()} CU (>${Math.round(ratio * 100)}% of budget ${limit.toLocaleString()}).`,
        recommendation: 'Set an explicit ComputeBudget unit limit to avoid overpaying priority fees.',
      });
    }
  }

  // 7. ELEVATED_FEE
  const feeLamports = meta.fee ?? 0;
  if (feeLamports > 1_000_000) {
    findings.push({
      id: 'ELEVATED_FEE',
      severity: 'low',
      title: 'Elevated Transaction Fee (> 0.001 SOL)',
      detail: `Paid ${(feeLamports / LAMPORTS_PER_SOL).toFixed(6)} SOL (${feeLamports.toLocaleString()} lamports).`,
      recommendation: 'Check setComputeUnitPrice priority fee settings before submitting.',
    });
  }

  // 8. V0_ALT_USAGE
  const altCount = (meta.loadedAddresses?.writable?.length || 0) + (meta.loadedAddresses?.readonly?.length || 0);
  if (version !== 'legacy' || altCount > 0) {
    findings.push({
      id: 'V0_ALT_USAGE',
      severity: 'info',
      title: `Versioned v${version} Transaction with Address Lookup Tables`,
      detail: `Resolved ${altCount} dynamically loaded ALT account(s) via maxSupportedTransactionVersion: 1.`,
      recommendation: 'Always review loaded ALT writable accounts in addition to static keys.',
    });
  }

  // Compute Safety Score (100 = cleanest)
  let riskScore = 100;
  for (const f of findings) {
    riskScore -= SEVERITY_DEDUCTION[f.severity] ?? 0;
  }
  riskScore = Math.max(0, Math.min(100, riskScore));

  let grade = 'SAFE';
  if (riskScore < 55 || findings.some((f) => f.severity === 'high')) {
    grade = 'HIGH RISK';
  } else if (riskScore < 85) {
    grade = 'CAUTION';
  }

  const feeSol = Number((feeLamports / LAMPORTS_PER_SOL).toFixed(9));
  const computeEfficiency =
    cuConsumed && computeUnitLimit ? Number(((cuConsumed / computeUnitLimit) * 100).toFixed(1)) : null;

  return {
    signature,
    network: options.network || tx.network || 'devnet',
    simulated: Boolean(options.simulated || tx.simulated),
    slot: tx.slot ?? null,
    blockTime: tx.blockTime ?? null,
    blockTimeIso: tx.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null,
    version,
    status: meta.err ? 'failed' : 'success',
    errorSummary: meta.err ? decodeFailureReason(meta.err, logs) : null,
    feeLamports,
    feeSol,
    computeUnitsConsumed: cuConsumed,
    computeUnitLimit,
    computeUnitPriceMicroLamports,
    computeEfficiencyPct: computeEfficiency,
    accountCount: accountKeys.length,
    altLoadedCount: altCount,
    signers: accountKeys.filter((a) => a.signer).map((a) => a.pubkey),
    riskScore,
    grade,
    findings,
    solChanges,
    tokenChanges,
    instructions: allInstructions,
    logs: logs.slice(0, 24),
  };
}

/**
 * Analyze a Solana wallet snapshot for empty rent-reclaimable token accounts and active delegate risks.
 */
export function analyzeWallet(snapshot) {
  const lamports = snapshot.lamports ?? 0;
  const solBalance = Number((lamports / LAMPORTS_PER_SOL).toFixed(9));
  const rawAccounts = snapshot.tokenAccounts || [];

  const parsedAccounts = rawAccounts.map((acc) => {
    const info = acc.account?.data?.parsed?.info || {};
    const tokenAmount = info.tokenAmount || {};
    const uiAmount = Number(tokenAmount.uiAmountString ?? tokenAmount.uiAmount ?? 0);
    const delegate = info.delegate || null;
    const delegatedAmount = info.delegatedAmount?.uiAmountString ?? info.delegatedAmount?.amount ?? null;

    return {
      pubkey: acc.pubkey,
      tokenProgram: acc.tokenProgram || 'SPL Token',
      mint: info.mint || 'unknown',
      uiAmount,
      decimals: tokenAmount.decimals ?? 0,
      state: info.state || 'initialized',
      delegate,
      delegatedAmount,
      isEmpty: uiAmount === 0,
      reclaimableSol: uiAmount === 0 ? TOKEN_ACCOUNT_RENT_SOL : 0,
    };
  });

  const emptyAccounts = parsedAccounts.filter((a) => a.isEmpty);
  const delegatedAccounts = parsedAccounts.filter((a) => Boolean(a.delegate));
  const frozenAccounts = parsedAccounts.filter((a) => a.state === 'frozen');
  const reclaimableRentSol = Number((emptyAccounts.length * TOKEN_ACCOUNT_RENT_SOL).toFixed(6));

  const findings = [];
  if (delegatedAccounts.length > 0) {
    findings.push({
      id: 'WALLET_ACTIVE_DELEGATES',
      severity: 'high',
      title: `${delegatedAccounts.length} Active Token Delegate Approval(s)`,
      detail: delegatedAccounts
        .map((a) => `Mint ${a.mint.slice(0, 8)}... delegated to ${a.delegate}`)
        .join('; '),
      recommendation: 'Revoke unnecessary SPL token delegates so third parties cannot spend your balance.',
    });
  }
  if (emptyAccounts.length > 0) {
    findings.push({
      id: 'WALLET_RECLAIMABLE_RENT',
      severity: 'medium',
      title: `${emptyAccounts.length} Empty Token Account(s) Locking Rent`,
      detail: `${emptyAccounts.length} zero-balance token accounts lock ~${reclaimableRentSol} SOL in refundable rent.`,
      recommendation: 'Close unused zero-balance ATAs to reclaim locked SOL safely.',
    });
  }
  if (frozenAccounts.length > 0) {
    findings.push({
      id: 'WALLET_FROZEN_ACCOUNTS',
      severity: 'low',
      title: `${frozenAccounts.length} Frozen Token Account(s)`,
      detail: 'Frozen accounts cannot transfer or be closed unless thawed by the freeze authority.',
      recommendation: 'Ignore spam/scam frozen airdrop accounts.',
    });
  }

  let hygieneScore = 100 - delegatedAccounts.length * 30 - Math.min(30, emptyAccounts.length * 5);
  hygieneScore = Math.max(0, Math.min(100, hygieneScore));

  return {
    address: snapshot.address,
    network: snapshot.network || 'devnet',
    simulated: Boolean(snapshot.simulated),
    solBalance,
    lamports,
    totalTokenAccounts: parsedAccounts.length,
    emptyAccountCount: emptyAccounts.length,
    reclaimableRentSol,
    activeDelegateCount: delegatedAccounts.length,
    frozenAccountCount: frozenAccounts.length,
    hygieneScore,
    grade: delegatedAccounts.length > 0 ? 'HIGH RISK' : emptyAccounts.length > 0 ? 'OPTIMIZABLE' : 'CLEAN',
    findings,
    tokenAccounts: parsedAccounts,
    recentSignatures: snapshot.recentSignatures || [],
  };
}

/**
 * Clearly labeled simulated high-risk transaction payload for auditing demonstrations.
 */
export function getSampleHighRiskTx() {
  return {
    simulated: true,
    network: 'devnet-simulation',
    slot: 532979100,
    blockTime: Math.floor(Date.now() / 1000) - 180,
    version: 0,
    transaction: {
      signatures: ['SIMULATED_AUDIT_CASE_SPL_APPROVE_AND_AUTHORITY_DRAIN_DEMO'],
      message: {
        accountKeys: [
          { pubkey: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', signer: true, writable: true },
          { pubkey: '9zDrainerSpoofProgram11111111111111111111111', signer: false, writable: false },
          { pubkey: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', signer: false, writable: false },
        ],
        instructions: [
          {
            programId: 'ComputeBudget111111111111111111111111111111',
            parsed: { type: 'setComputeUnitLimit', info: { units: 200000 } },
          },
          {
            programId: 'ComputeBudget111111111111111111111111111111',
            parsed: { type: 'setComputeUnitPrice', info: { microLamports: 6500000 } },
          },
          {
            programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
            parsed: {
              type: 'approveChecked',
              info: {
                source: '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T',
                mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
                delegate: 'BadDelegateWallet999999999999999999999999999',
                tokenAmount: { uiAmountString: '1000000', decimals: 6 },
              },
            },
          },
          {
            programId: '9zDrainerSpoofProgram11111111111111111111111',
            data: '3Bxs4Thw',
            accounts: ['7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'],
          },
        ],
      },
    },
    meta: {
      err: null,
      fee: 1305000,
      computeUnitsConsumed: 178400,
      preBalances: [2500000000, 1141440, 2000000],
      postBalances: [2498695000, 1141440, 2000000],
      loadedAddresses: {
        writable: ['ALTWritableVaultAccount88888888888888888888888'],
        readonly: ['ALTReadonlyOracleConfig77777777777777777777777'],
      },
      innerInstructions: [
        {
          index: 3,
          instructions: [
            {
              programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
              parsed: {
                type: 'setAuthority',
                info: {
                  authorityType: 'AccountOwner',
                  newAuthority: 'BadDelegateWallet999999999999999999999999999',
                },
              },
            },
            {
              programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
              parsed: {
                type: 'closeAccount',
                info: {
                  destination: 'BadDelegateWallet999999999999999999999999999',
                },
              },
            },
          ],
        },
      ],
      preTokenBalances: [
        {
          accountIndex: 2,
          mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
          owner: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
          uiTokenAmount: { uiAmountString: '250.0', decimals: 6 },
        },
      ],
      postTokenBalances: [
        {
          accountIndex: 2,
          mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
          owner: 'BadDelegateWallet999999999999999999999999999',
          uiTokenAmount: { uiAmountString: '250.0', decimals: 6 },
        },
      ],
      logMessages: [
        'Program ComputeBudget111111111111111111111111111111 invoke [1]',
        'Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA invoke [1]',
        'Program log: Instruction: ApproveChecked',
        'Program 9zDrainerSpoofProgram11111111111111111111111 invoke [1]',
        'Program log: Instruction: SetAuthority (CPI)',
      ],
    },
  };
}

/**
 * Clearly labeled simulated wallet audit payload for demonstrating delegate & rent detection.
 */
export function getSampleWalletAudit() {
  return {
    simulated: true,
    address: 'SIMULATED_WALLET_HYGIENE_AUDIT_DEMO',
    network: 'devnet-simulation',
    lamports: 1_420_000_000,
    tokenAccounts: [
      {
        pubkey: 'ATA_USDC_Active_Delegate_Risk_11111111111111',
        tokenProgram: 'SPL Token',
        account: {
          data: {
            parsed: {
              info: {
                mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
                state: 'initialized',
                delegate: 'UnknownRouterDelegate777777777777777777777',
                delegatedAmount: { uiAmountString: '50000' },
                tokenAmount: { uiAmountString: '124.50', decimals: 6 },
              },
            },
          },
        },
      },
      {
        pubkey: 'ATA_Empty_Dust_Account_A_2222222222222222222',
        tokenProgram: 'SPL Token',
        account: {
          data: {
            parsed: {
              info: {
                mint: 'So11111111111111111111111111111111111111112',
                state: 'initialized',
                tokenAmount: { uiAmountString: '0', decimals: 9 },
              },
            },
          },
        },
      },
      {
        pubkey: 'ATA_Empty_Dust_Account_B_3333333333333333333',
        tokenProgram: 'Token-2022',
        account: {
          data: {
            parsed: {
              info: {
                mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
                state: 'initialized',
                tokenAmount: { uiAmountString: '0', decimals: 6 },
              },
            },
          },
        },
      },
      {
        pubkey: 'ATA_Empty_Dust_Account_C_4444444444444444444',
        tokenProgram: 'SPL Token',
        account: {
          data: {
            parsed: {
              info: {
                mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
                state: 'initialized',
                tokenAmount: { uiAmountString: '0', decimals: 5 },
              },
            },
          },
        },
      },
    ],
    recentSignatures: [
      { signature: 'SIMULATED_RECENT_TX_1', slot: 532979050, err: null },
      { signature: 'SIMULATED_RECENT_TX_2', slot: 532978900, err: { InstructionError: [0, { Custom: 1 }] } },
    ],
  };
}
