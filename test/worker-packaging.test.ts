// Native Node will not strip TypeScript in node_modules by default. Exercise the
// real packaged worker there (and with spaces), not just the checkout loader.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { defaults } from '../src/profiles.ts';
import { removeDir } from './support.ts';

test('the source worker loads its algorithms inside an installed node_modules path with spaces', { timeout: 10000 }, async () => {
  const root = mkdtempSync('/tmp/oc-worker package-');
  const pkg = join(root, 'node_modules', 'fixture'), profile = join(root, 'profile');
  mkdirSync(pkg, { recursive: true }); mkdirSync(profile);
  cpSync(new URL('../src/', import.meta.url), join(pkg, 'src'), { recursive: true });
  writeFileSync(join(pkg, 'package.json'), '{"type":"module"}');
  writeFileSync(join(profile, 'config.json'), JSON.stringify(defaults));
  const worker = new Worker(pathToFileURL(join(pkg, 'src/persistence-worker.mjs')), {
    execArgv: ['--experimental-transform-types', '--disable-warning=ExperimentalWarning'],
  });
  try {
    const reply = new Promise<{ error?: { message: string }; value: unknown }>((resolve, reject) => {
      worker.once('message', resolve); worker.once('error', reject);
    });
    worker.postMessage({ id: 1, operation: 'profiles', args: ['completeConfig', profile] });
    const result = await reply;
    assert.equal(result.error, undefined, result.error?.message);
    assert.deepEqual(result.value, defaults);
  } finally { await worker.terminate(); removeDir(root); }
});
