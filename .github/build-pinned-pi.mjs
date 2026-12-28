// CI has sibling checkouts (optchat, pi). Prepare a disposable npm consumer
// just like local-install/build.mjs, never changing the committed manifests.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { produceArtifactSet } from '../../pi/scripts/package-artifacts.mjs';
import { wireConsumer } from '../../pi/scripts/local-package-install.mjs';

const pin = (await readFile('local-install/pi.commit', 'utf8')).trim();
const artifactSet = produceArtifactSet({ repoRoot: '../pi', outDir: 'pi-artifacts', offlineModelData: true });
assert.equal(artifactSet.source.commit, pin, 'Pi checkout differs from local-install/pi.commit');
const lock = JSON.parse(await readFile('../pi/package-lock.json', 'utf8'));
const aws = '@aws-sdk/middleware-websocket';
// wireConsumer also overrides transitive workspace dependencies. Keep every
// direct Pi devDependency local, even if the peer list changes upstream.
const manifest = wireConsumer({ artifactSet, consumerDirectory: '.', packageNames: ['@earendil-works/pi-coding-agent'] });
manifest.overrides[aws] = lock.packages[`node_modules/${aws}`].version;
await writeFile('package.json', JSON.stringify(manifest, null, 2) + '\n');
