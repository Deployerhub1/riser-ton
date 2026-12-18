// Print-only deploy helper for CovenantHouse. It NEVER sends anything and
// never touches keys/mnemonics: it prints the predicted house address and
// the StateInit so the owner can deploy from their own wallet
// (Tonkeeper / Blueprint) and verify the address matches.
//
// Usage:
//   OWNER_ADDRESS=UQ... NETWORK=testnet node scripts/deploy.mjs
//   OWNER_ADDRESS=UQ... NETWORK=mainnet node scripts/deploy.mjs
// Optional: FORTUNA_ADDRESS=... overrides the pinned Fortuna address
// (only for a private Fortuna deployment; default is the live one).
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Address, Cell, beginCell, contractAddress, storeStateInit } from '@ton/core';
import { houseInitData } from '../wrappers/init.mjs';
import { FORTUNA_MAINNET, FORTUNA_TESTNET } from '../wrappers/opcodes.ts';

if (process.argv.includes('--send')) {
  console.error('Refusing: this script is print-only by design. Deploy from your own wallet (see steps below / README). No keys are handled here.');
  process.exit(2);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const compiledPath = join(root, 'build', 'CovenantHouse.compiled.json');
if (!existsSync(compiledPath)) {
  console.error('Missing build/CovenantHouse.compiled.json — run `npm run compile` first.');
  process.exit(1);
}
const { codeBoc64, codeHashHex, tolkVersion } = JSON.parse(readFileSync(compiledPath, 'utf8'));

const ownerRaw = process.env.OWNER_ADDRESS;
if (!ownerRaw) {
  console.error('Set OWNER_ADDRESS to the owner wallet address, e.g. OWNER_ADDRESS=UQ... NETWORK=testnet node scripts/deploy.mjs');
  process.exit(1);
}
const network = (process.env.NETWORK || 'testnet').toLowerCase();
if (network !== 'mainnet' && network !== 'testnet') {
  console.error(`NETWORK must be "mainnet" or "testnet", got "${network}"`);
  process.exit(1);
}
const testnet = network === 'testnet';
const owner = Address.parse(ownerRaw);
const fortuna = Address.parse(
  process.env.FORTUNA_ADDRESS || (testnet ? FORTUNA_TESTNET : FORTUNA_MAINNET),
);

const code = Cell.fromBase64(codeBoc64);
const data = houseInitData({ owner, fortuna });
const address = contractAddress(0, { code, data });
const stateInit = beginCell().store(storeStateInit({ code, data })).endCell();

console.log(`Network:        ${network}`);
console.log(`Owner:          ${owner.toString({ testOnly: testnet })}`);
console.log(`Fortuna pinned: ${fortuna.toString({ testOnly: testnet })}`);
console.log(`Code hash:      ${codeHashHex} (tolk ${tolkVersion})`);
console.log(`House address:  ${address.toString({ bounceable: false, testOnly: testnet })}`);
console.log(`  bounceable:   ${address.toString({ bounceable: true, testOnly: testnet })}`);
console.log(`  raw:          ${address.toRawString()}`);
console.log(`StateInit BoC (base64):\n${stateInit.toBoc().toString('base64')}`);
console.log(`
Deploy steps (owner wallet required — this script sends nothing):
  1. From the owner wallet, send >= 0.5 TON to the house address above with
     the StateInit attached (Blueprint: provider.deploy(stateInit, value);
     Tonkeeper: use a dapp/Blueprint flow that accepts a StateInit).
     Empty body is fine; the house accepts plain top-ups.
  2. Verify getters: owner() == your wallet, fortuna() == pinned address.
  3. SetToken (0x52495301) with the RISER jetton master address.
     Correctable until step 4, then locked forever (v2 guardrails).
  4. Read get_wallet_address(house) from the jetton master off-chain, then
     SetHouseJettonWallet (0x52495302) with that wallet address. Once only.
  5. SetDeadWallet (0x52495303), fund the bank with a jetton transfer to the
     house carrying forward-payload tag 0x52495346 ("RISF"), keep a TON
     float in the house for jetton-transfer messages, then open play.`);
