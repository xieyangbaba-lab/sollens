/**
 * Registry of well-known Solana on-chain programs for deterministic identification.
 */

export const KNOWN_PROGRAMS = {
  '11111111111111111111111111111111': {
    name: 'System Program',
    category: 'Core',
    verified: true,
  },
  ComputeBudget111111111111111111111111111111: {
    name: 'Compute Budget',
    category: 'Core',
    verified: true,
  },
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: {
    name: 'SPL Token Program',
    category: 'Token',
    verified: true,
  },
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: {
    name: 'Token-2022 Program',
    category: 'Token',
    verified: true,
  },
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: {
    name: 'Associated Token Account',
    category: 'Token',
    verified: true,
  },
  Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo: {
    name: 'Memo Program v1',
    category: 'Utility',
    verified: true,
  },
  MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr: {
    name: 'Memo Program v2',
    category: 'Utility',
    verified: true,
  },
  Vote111111111111111111111111111111111111111: {
    name: 'Vote Program',
    category: 'Consensus',
    verified: true,
  },
  Stake11111111111111111111111111111111111111: {
    name: 'Stake Program',
    category: 'Consensus',
    verified: true,
  },
  BPFLoaderUpgradeab1e11111111111111111111111: {
    name: 'BPF Upgradeable Loader',
    category: 'Core',
    verified: true,
  },
  AddressLookupTab1e1111111111111111111111111: {
    name: 'Address Lookup Table',
    category: 'Core',
    verified: true,
  },
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: {
    name: 'Jupiter Aggregator v6',
    category: 'DeFi',
    verified: true,
  },
  '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8': {
    name: 'Raydium AMM v4',
    category: 'DeFi',
    verified: true,
  },
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: {
    name: 'Raydium CLMM',
    category: 'DeFi',
    verified: true,
  },
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: {
    name: 'Orca Whirlpool',
    category: 'DeFi',
    verified: true,
  },
  metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s: {
    name: 'Metaplex Token Metadata',
    category: 'NFT',
    verified: true,
  },
  CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d: {
    name: 'Metaplex Core',
    category: 'NFT',
    verified: true,
  },
  KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD: {
    name: 'Kamino Lending',
    category: 'DeFi',
    verified: true,
  },
  dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH: {
    name: 'Drift Protocol v2',
    category: 'DeFi',
    verified: true,
  },
  DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh: {
    name: 'MagicBlock Delegation',
    category: 'Rollup',
    verified: true,
  },
};

/**
 * Resolve a Solana program ID to metadata.
 * @param {string} programId
 * @returns {{ programId: string, name: string, category: string, verified: boolean }}
 */
export function resolveProgram(programId) {
  const entry = KNOWN_PROGRAMS[programId];
  if (entry) {
    return { programId, ...entry };
  }
  return {
    programId,
    name: 'Unverified Program',
    category: 'Unknown',
    verified: false,
  };
}
