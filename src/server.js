import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  fetchLatestLiveTransaction,
  fetchTransaction,
  fetchWalletSnapshot,
} from './rpc.js';
import {
  analyzeTransaction,
  analyzeWallet,
  getSampleHighRiskTx,
  getSampleWalletAudit,
} from './analyzer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function serveStatic(res, relPath) {
  const safePath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = path.join(ROOT_DIR, safePath);
  if (!fullPath.startsWith(ROOT_DIR)) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }
  try {
    const content = await fs.readFile(fullPath);
    const ext = path.extname(fullPath);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(content);
  } catch {
    sendJson(res, 404, { error: `Not found: ${relPath}` });
  }
}

export function createAppServer() {
  return http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    const pathname = reqUrl.pathname;
    const network = reqUrl.searchParams.get('network') || 'devnet';

    try {
      if (pathname === '/api/health') {
        sendJson(res, 200, { ok: true, service: 'sollens', version: '0.1.0', mode: 'server' });
        return;
      }

      if (pathname === '/api/live-tx') {
        const live = await fetchLatestLiveTransaction(network);
        const analysis = analyzeTransaction(live.transaction, {
          network: live.network,
          simulated: false,
        });
        sendJson(res, 200, { ...analysis, rpcLatencyMs: live.rpcLatencyMs });
        return;
      }

      if (pathname.startsWith('/api/tx/')) {
        const signature = decodeURIComponent(pathname.slice('/api/tx/'.length)).trim();
        if (!signature) {
          sendJson(res, 400, { error: 'Missing transaction signature' });
          return;
        }
        const fetched = await fetchTransaction(signature, network);
        const analysis = analyzeTransaction(fetched.transaction, {
          network: fetched.network,
          simulated: false,
        });
        sendJson(res, 200, { ...analysis, rpcLatencyMs: fetched.rpcLatencyMs });
        return;
      }

      if (pathname.startsWith('/api/wallet/')) {
        const address = decodeURIComponent(pathname.slice('/api/wallet/'.length)).trim();
        if (!address) {
          sendJson(res, 400, { error: 'Missing wallet address' });
          return;
        }
        const snapshot = await fetchWalletSnapshot(address, network);
        const report = analyzeWallet(snapshot);
        sendJson(res, 200, { ...report, rpcLatencyMs: snapshot.rpcLatencyMs });
        return;
      }

      if (pathname === '/api/sample/high-risk') {
        const sample = getSampleHighRiskTx();
        sendJson(res, 200, analyzeTransaction(sample, { simulated: true, network: 'devnet-simulation' }));
        return;
      }

      if (pathname === '/api/sample/wallet') {
        const sample = getSampleWalletAudit();
        sendJson(res, 200, analyzeWallet(sample));
        return;
      }

      if (pathname === '/api/test-summary') {
        try {
          const raw = (await fs.readFile(path.join(ROOT_DIR, 'test-results.json'), 'utf-8')).replace(/^\uFEFF/, '');
          sendJson(res, 200, JSON.parse(raw));
        } catch {
          sendJson(res, 200, {
            available: false,
            note: 'Run `npm test` to generate test-results.json',
          });
        }
        return;
      }

      if (pathname === '/' || pathname === '/index.html') {
        await serveStatic(res, 'index.html');
        return;
      }

      if (pathname.startsWith('/src/') || pathname === '/test-results.json') {
        await serveStatic(res, pathname.slice(1));
        return;
      }

      sendJson(res, 404, { error: `Unknown route: ${pathname}` });
    } catch (err) {
      sendJson(res, 500, { error: err.message || 'Internal server error' });
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createAppServer();
  server.listen(PORT, HOST, () => {
    console.log(`SolLens dashboard listening on http://${HOST}:${PORT}`);
  });
}
