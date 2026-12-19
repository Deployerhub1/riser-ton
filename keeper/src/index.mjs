// index.mjs — entry point: config, wallet, health endpoint, keeper loop.
//
//   node src/index.mjs            (npm start)
//   KEEPER_DRY_RUN=1 npm start    prints actions, sends nothing
//
// Health: GET /health -> { ok, revealsLeft, lastRevealAt, pendingSeen,
//   pendingByKind, headKind, headDeadline, secondsToHeadTimeout,
//   nextChainQueued, ... }
// No secrets are exposed on the health endpoint or in logs, ever.

import { createServer } from 'node:http';
import { loadConfig } from './config.mjs';
import { HASH_DEFINITION } from './chain.mjs';
import { createClient, createKeeperWallet, friendlyAddress } from './ton.mjs';
import { Keeper } from './keeper.mjs';
import { log } from './log.mjs';

async function main() {
  const config = loadConfig();
  const client = createClient(config);
  const verifyClient = config.verifyRpcEndpoint
    ? createClient(config, config.verifyRpcEndpoint)
    : null;

  let wallet = null;
  if (config.mnemonic) {
    wallet = await createKeeperWallet(client, config);
  }

  log.info('riser-ton keeper starting', {
    network: config.network,
    dryRun: config.dryRun,
    house: config.houseAddress,
    keeperWallet: wallet ? friendlyAddress(wallet.address, config.network) : null,
    rpcEndpoint: config.rpcEndpoint,
    verifyRpcEndpoint: config.verifyRpcEndpoint,
    chainFile: config.chainFile,
    chainLength: config.chainLength,
    rotateBelow: config.rotateBelow,
    msgValueTon: config.msgValueTon,
    pollMs: config.pollMs,
    fastPollMs: config.fastPollMs,
    hotWindowMs: config.hotWindowMs,
    confirmPollMs: config.confirmPollMs,
    rpcMinIntervalMs: config.rpcMinIntervalMs,
    toncenterApiKeySet: !!config.toncenterApiKey,
    hashDefinition: HASH_DEFINITION,
  });
  if (config.dryRun) {
    log.warn('DRY RUN: actions are printed, nothing is sent. Generated chain is still persisted (encrypted) so the owner can commit that same chain.');
  }
  if (!wallet) {
    log.warn('no KEEPER_MNEMONIC set (dry-run only): keeper wallet address unknown');
  }

  const keeper = new Keeper(config, { client, wallet, verifyClient });

  const server = createServer((req, res) => {
    if (req.url === '/health' && req.method === 'GET') {
      const body = JSON.stringify(keeper.health);
      res.writeHead(keeper.health.ok ? 200 : 503, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      res.end(body);
    } else {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    }
  });
  server.listen(config.port, () => {
    log.info('health endpoint listening', { port: config.port, path: '/health' });
  });

  const shutdown = (signal) => {
    log.info('shutting down', { signal });
    keeper.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  await keeper.start();
}

main().catch((err) => {
  log.error('keeper failed to start', { error: err.message });
  process.exit(1);
});
