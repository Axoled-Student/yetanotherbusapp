// CVE-2026-111497 is in Node's bundled native Brotli decoder. Updating npm
// packages alone does not fix it; each supported release line has its own
// floor. package.json `engines.node` is the single source of those floors.
import { readFileSync } from 'node:fs';

export function parseNodeFloors(range) {
  const floors = new Map();
  for (const part of `${range ?? ''}`.split('||')) {
    const match = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(part.trim());
    if (!match) {
      throw new Error(
        `Unsupported engines.node range "${range}": expected "^x.y.z" entries joined by "||".`,
      );
    }
    const [major, minor, patch] = match.slice(1).map(Number);
    if (floors.has(major)) {
      throw new Error(`engines.node lists Node.js ${major} more than once.`);
    }
    floors.set(major, [minor, patch]);
  }
  return floors;
}

export function readNodeFloors() {
  const manifest = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  );
  return parseNodeFloors(manifest.engines?.node);
}

export function isSafeNode(version, floors = readNodeFloors()) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return false;
  const [major, minor, patch] = match.slice(1).map(Number);
  const minimum = floors.get(major);
  return (
    minimum !== undefined &&
    (minor > minimum[0] || (minor === minimum[0] && patch >= minimum[1]))
  );
}

export function requireSafeNode(
  version = process.versions.node,
  floors = readNodeFloors(),
) {
  if (isSafeNode(version, floors)) return;
  const supported = [...floors]
    .sort(([a], [b]) => a - b)
    .map(([major, [minor, patch]]) => `${major}.${minor}.${patch}+`);
  throw new Error(
    `Node.js ${version} is unsupported for CVE-2026-111497 (HTTP2Shell). ` +
      `Use Node.js ${supported.join(', ')} within those release lines; ` +
      '.node-version selects the project default.',
  );
}
