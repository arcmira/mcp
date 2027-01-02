import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { minPins, pins } = JSON.parse(readFileSync(new URL('./tear.pins.json', import.meta.url), 'utf8'));
assert(Number.isInteger(minPins) && minPins >= 7 && pins.length >= minPins, 'Tear pin floor');
assert.equal(new Set(pins.map(p => p.name)).size, pins.length, 'duplicate pin name');
assert.equal(new Set(pins.map(p => p.token)).size, pins.length, 'duplicate replay');

function replay({ test, token }, cwd) {
  assert(/^[a-z-]+$/.test(test) && /^tpbt1_[\w-]+$/.test(token));
  const file = `tests/tear/${test}.system.ts`;
  const run = spawnSync('tear', ['test', file, '--test', test, '--replay', token, '--twice'], {
    cwd, encoding: 'utf8', timeout: 60_000,
  });
  if (run.error) throw run.error;
  return { status: run.status, output: run.stdout + run.stderr };
}

for (const pin of pins) {
  const { status, output } = replay(pin);
  assert.equal(status, 0, output);
  console.log(pin.name, output.split('\n', 1)[0]);
}

function kill(name, file, before, after, failure) {
  const pin = pins.find(p => p.name === name);
  assert(pin, `Missing pin ${name}`);
  mkdirSync('.tear-failures', { recursive: true });
  const cwd = mkdtempSync('.tear-failures/mutant-');
  try {
    for (const path of ['tests/tear', 'tests/hooks', 'src', 'package.json', 'server.json']) {
      cpSync(path, join(cwd, path), { recursive: true });
    }
    const target = join(cwd, file);
    const source = readFileSync(target, 'utf8');
    assert.equal(source.split(before).length, 2, `Expected one mutation site in ${file}`);
    writeFileSync(target, source.replace(before, after));
    const { status, output } = replay(pin, cwd);
    assert.equal(status, 1, output);
    assert(output.includes(`assert:${failure} `), output);
    console.log(`Killed ${name} with ${failure}`);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

kill('preflight-before-auth', 'src/index.ts', "request.method === 'OPTIONS' && request.headers.get('origin')", 'false', 'allowed-preflight');
kill('invalid-retired-envelope', 'src/fast-mcp.ts',
  "    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {\n      return strictFallback",
  "    if (typeof msg.method !== 'string') {\n      return strictFallback", 'reject-invalid');
