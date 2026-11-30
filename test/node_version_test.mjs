import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  isSafeNode,
  parseNodeFloors,
  readNodeFloors,
  requireSafeNode,
} from '../scripts/node-version.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const manifest = JSON.parse(read('../package.json'));

test('accepts the patched releases and later patches in each supported line', () => {
  for (const version of ['22.23.4', '22.24.0', '24.22.1', '24.22.2', '26.12.1']) {
    assert.doesNotThrow(() => requireSafeNode(version));
  }
});

test('blocks vulnerable, EOL, unsupported and prerelease runtimes', () => {
  for (const version of [
    '20.20.0', '22.23.3', '24.2.0', '24.22.0', '25.9.0', '26.12.0',
    '24.22.1-rc.1', 'invalid',
  ]) {
    assert.throws(() => requireSafeNode(version), /CVE-2026-111497/);
  }
});

test('the checked-in default runtime passes the guard', () => {
  assert.doesNotThrow(() => requireSafeNode(read('../.node-version').trim()));
});

test('the guard floors are exactly the engines.node ranges', () => {
  const floors = readNodeFloors();
  assert.deepEqual(
    [...floors].map(([major, [minor, patch]]) => `^${major}.${minor}.${patch}`),
    manifest.engines.node.split('||').map((part) => part.trim()),
  );
  for (const [major, [minor, patch]] of floors) {
    assert.equal(isSafeNode(`${major}.${minor}.${patch}`), true);
    assert.equal(isSafeNode(`${major}.${minor}.${patch + 1}`), true);
    assert.equal(isSafeNode(`${major}.${minor + 1}.0`), true);
    const below = patch > 0
      ? `${major}.${minor}.${patch - 1}`
      : `${major}.${minor - 1}.999`;
    assert.equal(isSafeNode(below), false);
    assert.match(
      (() => {
        try {
          requireSafeNode(below);
        } catch (error) {
          return error.message;
        }
        return '';
      })(),
      new RegExp(`${major}\\.${minor}\\.${patch}\\+`),
    );
  }
});

test('engines.node ranges the guard cannot enforce are rejected', () => {
  for (const range of [undefined, '', '>=24.22.1', '^24.22', '^24.22.1 || ^24.23.0']) {
    assert.throws(() => parseNodeFloors(range), /engines\.node/);
  }
});

test('importing the predicate does not run the guard', () => {
  const source = read('../scripts/node-version.mjs');
  assert.doesNotMatch(source, /^requireSafeNode\(/m);
  assert.equal(isSafeNode('20.20.0'), false);
});

test('install, serve and stamp entry points run the guard', () => {
  for (const hook of ['preinstall', 'preserve:web']) {
    assert.equal(manifest.scripts[hook], 'node scripts/check-node-version.mjs');
  }
  assert.equal(manifest.scripts['predeploy:web'], 'node scripts/stamp-web-build.mjs');
  assert.match(read('../scripts/stamp-web-build.mjs'), /^import '\.\/check-node-version\.mjs';$/m);
  const cli = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('../scripts/check-node-version.mjs', import.meta.url))],
    { encoding: 'utf8' },
  );
  assert.equal(cli.status, 0, cli.stderr);
});
