// Responsiveness policy covers our additions plus the explicitly approved
// Settings exception. It does not migrate upstream memory/journal persistence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { applyConfigAsync, flushConfig, ensureLocalProfileAsync, snapshotBacktrackAsync, prepareBacktrackAsync, restoreBacktrackAsync } from '../src/runtime-persistence.ts';
import { persistenceBarrier } from '../src/persistence.ts';
import { defaults, loadConfig, saveConfig } from '../src/profiles.ts';
import { SnapshotGuard } from '../src/snapshot-guard.ts';
import { settingsPage, modelPicker } from '../src/settings-page.ts';
import { FileStore } from '../src/store.ts';
import { Memory } from '../src/memory.ts';
import { prepareBacktrack } from '../src/backtrack.ts';
import type { Theme } from '@earendil-works/pi-coding-agent';
import { removeDir } from './support.ts';

const plain = { fg: (_: string, text: string) => text, bold: (text: string) => text } as unknown as Theme;
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

test('queued model/Settings saves preserve order and unknown keys, and a failed save does not poison later choices', async () => {
  const dir = mkdtempSync('/tmp/oc-async-config-'), config = structuredClone(defaults);
  try {
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ ...config, futureSetting: 'keep' }));
    const first = applyConfigAsync(dir, config, { meatyBudget: 12 });
    const invalid = applyConfigAsync(dir, config, { maxAgents: 0 });
    const rejected = assert.rejects(invalid, /whole number/);
    const last = applyConfigAsync(dir, config, { meatyBudget: 34, subagent: { provider: 'fixture', model: 'latest', thinking: 'off' } });
    await Promise.all([first, rejected, last]); await flushConfig(config);
    assert.equal(config.meatyBudget, 34);
    assert.equal(config.maxAgents, defaults.maxAgents);
    assert.equal(config.subagent.model, 'latest');
    assert.equal(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).futureSetting, 'keep');
    assert.deepEqual(loadConfig(dir), config);
  } finally { removeDir(dir); }
});

test('model selection returns to Settings immediately, queues rapid choices, and only later confirms a durable save', async () => {
  const dir = mkdtempSync('/tmp/oc-async-page-'), config = structuredClone(defaults);
  try {
    saveConfig(dir, config);
    const page = settingsPage(plain, { profile: 'fixture', dir, config,
      models: [{ name: `${config.compactor.provider}/${config.compactor.model}`, thinking: ['low', 'medium', 'high'] }] }, () => {});
    page.handleInput('\r'); page.handleInput('\r'); page.handleInput('\x1b[A'); page.handleInput('\r');
    const pending = page.render(100).join('\n');
    assert.match(pending, /Saving compactor model/);
    assert.doesNotMatch(pending, /Thinking level|Saved compactor/);
    assert.equal(config.compactor.thinking, 'medium', 'no optimistic durable acknowledgement');
    // A second selection before the first save completes must win, not be lost.
    page.handleInput('\r'); page.handleInput('\r'); page.handleInput('\x1b[B'); page.handleInput('\x1b[B'); page.handleInput('\r');
    await page.saved();
    assert.equal(config.compactor.thinking, 'high');
    assert.match(page.render(100).join('\n'), /Saved compactor model/);
    assert.equal(loadConfig(dir).compactor.thinking, 'high');
    let closed = false;
    const picker = modelPicker(plain, 'compactor', { profile: 'fixture', dir, config,
      models: [{ name: 'fixture/other', thinking: ['off'] }] }, () => { closed = true; });
    picker.handleInput('\r'); picker.handleInput('\r');
    assert.ok(closed, 'standalone picker restores editor focus synchronously');
    assert.notEqual(config.compactor.model, 'other');
    await picker.saved();
    assert.equal(config.compactor.model, 'other');
  } finally { removeDir(dir); }
});

test('a failed asynchronous UI save is reported and rolls back its draft without changing live config', async () => {
  const dir = mkdtempSync('/tmp/oc-async-fail-'), config = structuredClone(defaults);
  try {
    mkdirSync(join(dir, 'config.json')); // readable profile directory, unwritable config target
    const page = settingsPage(plain, { profile: 'fixture', dir, config, models: [] }, () => {});
    page.handleInput('\x1b[B'); page.handleInput('\x1b[B'); page.handleInput('\r');
    page.handleInput('3'); page.handleInput('\r');
    assert.match(page.render(100).join('\n'), /Saving/);
    await assert.rejects(page.saved(), /Could not save/);
    assert.equal(config.subagentLevels, defaults.subagentLevels);
    assert.match(page.render(100).join('\n'), /Could not save/);
    assert.ok(statSync(join(dir, 'config.json')).isDirectory());
  } finally { removeDir(dir); }
});

test('full-profile snapshot/compression keeps the event loop alive, restores intact bytes and propagates validation failures', async () => {
  const dir = mkdtempSync('/tmp/oc-async-backtrack-');
  try {
    await persistenceBarrier(); // Exclude worker startup from the responsiveness observation.
    const bytes = randomBytes(4 * 1024 * 1024);
    writeFileSync(join(dir, 'large.bin'), bytes);
    let beats = 0;
    const timer = setInterval(() => beats++, 2);
    try { await snapshotBacktrackAsync(dir, 'typed input before expansion'); }
    finally { clearInterval(timer); }
    assert.ok(beats >= 3, `compression must not freeze timers (observed ${beats} beats)`);
    const plan = await prepareBacktrackAsync(dir, 1);
    assert.equal(plan.snapshot.input, 'typed input before expansion');
    writeFileSync(join(dir, 'large.bin'), 'changed');
    await restoreBacktrackAsync(dir, plan);
    assert.deepEqual(readFileSync(join(dir, 'large.bin')), bytes);
    await assert.rejects(prepareBacktrackAsync(dir, 1), /Only 0 backtrack/);
    await snapshotBacktrackAsync(dir, 'worker still usable after rejected task');
  } finally { removeDir(dir); }
});

test('async snapshots defer store mutations, serialize captures and drain before profile close', async () => {
  const dir = mkdtempSync('/tmp/oc-async-guard-'), guard = new SnapshotGuard();
  try {
    const base = new FileStore(dir); base.load();
    const store = guard.store(base), order: string[] = [];
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const first = guard.capture(async () => { order.push('first'); await held; });
    await tick();
    const appended = store.append({ i: 0, kind: 'user', date: new Date().toISOString(), text: 'deferred' });
    assert.throws(() => base.text(0).length, TypeError, 'append cannot race the profile copy');
    const second = guard.capture(async () => { order.push('second'); });
    let closed = false;
    const closing = guard.close().then(() => { closed = true; });
    await tick(); assert.equal(closed, false);
    release(); await Promise.all([first, second, appended, closing]);
    assert.deepEqual(order, ['first', 'second']);
    assert.equal(base.text(0), 'deferred');
    await assert.rejects(guard.capture(async () => {}), /shutting down/);
  } finally { removeDir(dir); }
});

test('reopening a registered local profile performs no redundant registry write', async () => {
  const root = mkdtempSync('/tmp/oc-async-local-');
  try {
    const home = join(root, 'home'), project = join(root, 'project'); mkdirSync(project);
    const dir = await ensureLocalProfileAsync(project, home);
    const registry = join(home, 'profiles', 'optid_config', 'registry.json'), before = statSync(registry).mtimeMs;
    const again = await ensureLocalProfileAsync(project, home);
    assert.equal(again, dir);
    assert.equal(statSync(registry).mtimeMs, before);
  } finally { removeDir(root); }
});

test('a summary finishing during an async capture cannot enter the saved tree/view halfway through', async () => {
  const dir = mkdtempSync('/tmp/oc-async-summary-'), guard = new SnapshotGuard();
  let finish!: () => void, started!: () => void;
  const began = new Promise<void>(resolve => { started = resolve; });
  const answer = new Promise<void>(resolve => { finish = resolve; });
  const memory = await Memory.open(dir, async () => { started(); await answer; return 'summary completed during snapshot'; },
    { store: guard.store(new FileStore(dir)) });
  try {
    memory.append('user', 'a long message '.repeat(100));
    await began; await memory.flushWrites();
    await guard.capture(async () => {
      const captured = snapshotBacktrackAsync(dir, 'next input');
      finish(); await tick(); // Summarizer runs while the worker copies the old disk state.
      await captured;
    });
    await memory.settle(undefined, 'tree'); await memory.flushWrites();
    assert.equal(memory.summary({ l: 0, i: 0 }), 'summary completed during snapshot');
    // Offline inspection is deliberately synchronous; the live harness receives
    // only a lightweight worker-owned handle, never the full archive payload.
    const plan = prepareBacktrack(dir, 1);
    assert.ok(!plan.snapshot.files.some(file => file.path.startsWith('tree/') &&
      Buffer.from(file.data, 'base64').toString('utf8').includes('summary completed during snapshot')));
    assert.equal(plan.snapshot.childrenActive, false);
  } finally { finish(); await memory.close(); removeDir(dir); }
});
