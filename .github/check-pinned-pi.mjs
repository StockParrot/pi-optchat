// Check what npm actually resolved on each OS. A registry package can have
// the same version as a patched fork, so also compare each tarball's digest.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const json = async path => JSON.parse(await readFile(path, 'utf8'));
const { source, packages } = await json('pi-artifacts/manifest.json');
assert.equal(source.commit, (await readFile('local-install/pi.commit', 'utf8')).trim());
const artifacts = new Map(packages.map(pkg => [pkg.name, pkg]));
const installed = (await json('package-lock.json')).packages;
for (const name of Object.keys((await json('package.json')).devDependencies)) {
  if (name.startsWith('@earendil-works/')) {
    assert.ok(artifacts.has(name) && installed[`node_modules/${name}`], `Missing pinned dependency: ${name}`);
  }
}
for (const [path, entry] of Object.entries(installed)) {
  const pkg = artifacts.get(path.split('node_modules/').at(-1));
  if (!pkg) continue;
  assert.equal(entry.resolved, `file:pi-artifacts/${pkg.tarball}`, path);
  assert.equal(entry.integrity, pkg.integrity, path);
  console.log(`${path}: ${pkg.version} from ${source.commit}`);
}
