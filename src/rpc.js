/**
 * Zero-dependency Solana JSON-RPC client with jittered exponential backoff
 * for handling HTTP 429/503 rate limits and transient network failures.
 * Compatible with both Node.js 18+ and modern browsers.
 */

export const NETWORK_URLS = {
  devnet: 'https://api.devnet.solana.com',
  mainnet: 'https://api.mainnet-beta.solana.com',
  testnet: 'https://api.testnet.solana.com',
};

const VOTE_PROGRAM = 'Vote111111111111111111111111111111111111111';
const SPL_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

export function resolveRpcUrl(networkOrUrl = 'devnet') {
  if (!networkOrUrl) return NETWORK_URLS.devnet;
  if (networkOrUrl.startsWith('http://') || networkOrUrl.startsWith('https://')) {
    return networkOrUrl;
  }
  return NETWORK_URLS[networkOrUrl.toLowerCase()] || NETWORK_URLS.devnet;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Execute a single Solana JSON-RPC request with exponential backoff on 429/503/timeouts.
 */
export async function rpcCall(networkOrUrl, method, params = [], opts = {}) {
  const url = resolveRpcUrl(networkOrUrl);
  const maxRetries = opts.maxRetries ?? 3;
  const baseDelayMs = opts.baseDelayMs ?? 350;
  const timeoutMs = opts.timeoutMs ?? 12000;
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;

  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const start = Date.now();
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method,
          params,
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (response.status === 429 || response.status === 503 || response.status === 502) {
        const retryAfter = Number(response.headers?.get?.('retry-after') || 0);
        const jitter = Math.floor(Math.random() * 150);
        const delay = retryAfter > 0 ? retryAfter * 1000 : baseDelayMs * 2 ** attempt + jitter;
        lastError = new Error(`RPC HTTP ${response.status} on ${method}`);
        if (attempt < maxRetries) {
          await sleep(delay);
          continue;
        }
        throw lastError;
      }

      if (!response.ok) {
        throw new Error(`RPC HTTP ${response.status}: ${response.statusText || 'Request failed'}`);
      }

      const payload = await response.json();
      if (payload.error) {
        throw new Error(`RPC error (${payload.error.code}): ${payload.error.message}`);
      }
      return {
        result: payload.result,
        latencyMs: Date.now() - start,
        retries: attempt,
      };
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      const isAbortOrNet = err.name === 'AbortError' || /fetch|network|timeout|ECONN|ENOTFOUND/i.test(err.message);
      if (attempt < maxRetries && (isAbortOrNet || /HTTP (429|502|503)/.test(err.message))) {
        const jitter = Math.floor(Math.random() * 150);
        await sleep(baseDelayMs * 2 ** attempt + jitter);
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

/**
 * Fetch a transaction by signature with jsonParsed encoding and v0 ALT support.
 */
export async function fetchTransaction(signature, network = 'devnet', opts = {}) {
  const { result, latencyMs, retries } = await rpcCall(
    network,
    'getTransaction',
    [
      signature,
      {
        encoding: 'jsonParsed',
        maxSupportedTransactionVersion: 1,
        commitment: 'confirmed',
      },
    ],
    opts
  );
  if (!result) {
    throw new Error(`Transaction not found on ${network}: ${signature}`);
  }
  return {
    transaction: result,
    slot: result.slot,
    blockTime: result.blockTime,
    rpcLatencyMs: latencyMs,
    retries,
    network,
  };
}

function scoreCandidateTx(tx) {
  const instructions = tx?.transaction?.message?.instructions || [];
  if (instructions.length === 0) return -1;
  const programIds = instructions.map((ix) => ix.programId);
  const allVote = programIds.every((id) => id === VOTE_PROGRAM);
  if (allVote) return -1;

  let score = instructions.length * 10;
  if (programIds.includes(SPL_TOKEN_PROGRAM) || programIds.includes(TOKEN_2022_PROGRAM)) {
    score += 40;
  }
  if ((tx?.meta?.innerInstructions || []).length > 0) {
    score += 25;
  }
  if ((tx?.meta?.postTokenBalances || []).length > 0) {
    score += 20;
  }
  if (tx?.version === 0) {
    score += 10;
  }
  return score;
}

/**
 * Scan up to 5 recent confirmed slots to retrieve a live, non-vote Solana transaction.
 */
export async function fetchLatestLiveTransaction(network = 'devnet', opts = {}) {
  const slotRes = await rpcCall(network, 'getSlot', [{ commitment: 'confirmed' }], opts);
  const latestSlot = slotRes.result;
  let totalLatency = slotRes.latencyMs;

  let bestCandidate = null;
  let bestScore = -1;

  for (let offset = 0; offset < 5; offset++) {
    const targetSlot = latestSlot - offset;
    try {
      const blockRes = await rpcCall(
        network,
        'getBlock',
        [
          targetSlot,
          {
            encoding: 'jsonParsed',
            transactionDetails: 'full',
            maxSupportedTransactionVersion: 1,
            rewards: false,
          },
        ],
        opts
      );
      totalLatency += blockRes.latencyMs;
      const block = blockRes.result;
      if (!block || !Array.isArray(block.transactions)) continue;

      for (const tx of block.transactions) {
        const s = scoreCandidateTx(tx);
        if (s > bestScore) {
          bestScore = s;
          bestCandidate = {
            slot: targetSlot,
            blockTime: block.blockTime,
            transaction: { ...tx, slot: targetSlot, blockTime: block.blockTime },
            rpcLatencyMs: totalLatency,
            network,
          };
          if (bestScore >= 50) return bestCandidate;
        }
      }
      if (bestCandidate) return bestCandidate;
    } catch (err) {
      // Skipped slots return RPC error -32007/-32009; continue backward cleanly
      if (/skipped|not available|cleaned up/i.test(err.message)) {
        continue;
      }
      throw err;
    }
  }

  throw new Error(`No non-vote transaction found in the latest 5 confirmed slots on ${network}`);
}

/**
 * Fetch wallet SOL balance, SPL & Token-2022 accounts, and recent signatures.
 */
export async function fetchWalletSnapshot(address, network = 'devnet', opts = {}) {
  const [balRes, splRes, t22Res, sigRes] = await Promise.all([
    rpcCall(network, 'getBalance', [address, { commitment: 'confirmed' }], opts),
    rpcCall(
      network,
      'getTokenAccountsByOwner',
      [address, { programId: SPL_TOKEN_PROGRAM }, { encoding: 'jsonParsed', commitment: 'confirmed' }],
      opts
    ),
    rpcCall(
      network,
      'getTokenAccountsByOwner',
      [address, { programId: TOKEN_2022_PROGRAM }, { encoding: 'jsonParsed', commitment: 'confirmed' }],
      opts
    ),
    rpcCall(network, 'getSignaturesForAddress', [address, { limit: 5 }], opts),
  ]);

  const tokenAccounts = [
    ...(splRes.result?.value || []).map((a) => ({ ...a, tokenProgram: 'SPL Token' })),
    ...(t22Res.result?.value || []).map((a) => ({ ...a, tokenProgram: 'Token-2022' })),
  ];

  return {
    address,
    network,
    lamports: balRes.result?.value ?? 0,
    tokenAccounts,
    recentSignatures: sigRes.result || [],
    rpcLatencyMs: Math.max(balRes.latencyMs, splRes.latencyMs, t22Res.latencyMs, sigRes.latencyMs),
  };
}
