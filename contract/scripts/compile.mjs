// Compile contracts/CovenantHouse.tolk with @ton/tolk-js.
// Writes build/CovenantHouse.compiled.json { codeBoc64, codeHashHex, ... }.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTolkCompiler, getTolkCompilerVersion } from '@ton/tolk-js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const entry = join(root, 'contracts', 'CovenantHouse.tolk');

export async function compileHouse() {
  const result = await runTolkCompiler({
    entrypointFileName: entry,
    fsReadCallback: (path) => readFileSync(resolve(path), 'utf8'),
  });
  if (result.status !== 'ok') {
    throw new Error(`Tolk compile failed:\n${result.message}`);
  }
  return result;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await compileHouse();
  mkdirSync(join(root, 'build'), { recursive: true });
  const out = {
    contract: 'CovenantHouse',
    tolkVersion: result.tolkVersion,
    compilerVersion: await getTolkCompilerVersion(),
    codeHashHex: result.codeHashHex,
    codeBoc64: result.codeBoc64,
  };
  const path = join(root, 'build', 'CovenantHouse.compiled.json');
  writeFileSync(path, JSON.stringify(out, null, 2) + '\n');
  console.log(`compiled OK (tolk ${result.tolkVersion})`);
  console.log(`code hash: ${result.codeHashHex}`);
  console.log(`wrote ${path}`);
}
