import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { prepareBacktrack, restoreBacktrack, snapshotBacktrack } from '../src/backtrack.ts';
import { Inbox } from '../src/inbox.ts';
import { beginLimits, endLimits, noteLimits, noteRefusal, readLimits } from '../src/limits.ts';
import { Memory } from '../src/memory.ts';
import { FileStore, localDay } from '../src/store.ts';
import { UsageLedger, emptyUsage } from '../src/usage.ts';
import { removeDir } from './support.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'oc-hybrid-'));
test('incremental rotation shares immutable blocks, preserves old gzip and collects only unreachable packs', () => {
  const dir = temp(), history = join(dir, '.backtrack'), file = join(dir, 'log'), id = 'a'.repeat(36);
  const packs = () => readdirSync(history).filter(n => n.endsWith('.pack'));
  try {
    mkdirSync(history);
    writeFileSync(join(history, 'index.json'), JSON.stringify([id]));
    writeFileSync(join(history, `${id}.json.gz`), gzipSync(JSON.stringify({ version: 1, input: 'legacy', childrenActive: false, files: [], directories: [] })));
    const bytes = randomBytes(512 * 1024);
    writeFileSync(file, bytes); snapshotBacktrack(dir, 'one');
    snapshotBacktrack(dir, 'same'); assert.equal(packs().length, 1);
    assert.equal(prepareBacktrack(dir, 3).snapshot.input, 'legacy');
    appendFileSync(file, 'tail'); snapshotBacktrack(dir, 'tail');
    assert.equal(packs().length, 2);
    assert.ok(packs().some(p => readFileSync(join(history, p)).length < 100));
    // Same length, different prefix: treating every change as an append would lose this edit.
    const changed = Buffer.concat([bytes, Buffer.from('tail')]); changed[0] ^= 1;
    writeFileSync(file, changed); snapshotBacktrack(dir, 'changed');
    assert.deepEqual(Buffer.from(prepareBacktrack(dir).snapshot.files[0].data, 'base64'), changed);
    restoreBacktrack(dir, prepareBacktrack(dir, 2));
    assert.deepEqual(readFileSync(file), Buffer.concat([bytes, Buffer.from('tail')]));
    assert.equal(packs().length, 1);
    restoreBacktrack(dir, prepareBacktrack(dir)); assert.deepEqual(readFileSync(file), bytes);
    assert.equal(packs().length, 0);
  } finally { removeDir(dir); }
});

test('a damaged pack cannot silently infect the next save; a damaged manifest fails closed', () => {
  const dir = temp(), history = join(dir, '.backtrack'), index = join(history, 'index.json');
  try {
    writeFileSync(join(dir, 'live'), 'safe'); snapshotBacktrack(dir, 'before');
    writeFileSync(join(history, readdirSync(history).find(n => n.endsWith('.pack'))!), 'bad');
    assert.throws(() => prepareBacktrack(dir)); snapshotBacktrack(dir, 'after');
    assert.equal(prepareBacktrack(dir).snapshot.files[0].data, Buffer.from('safe').toString('base64'));
    writeFileSync(index, readFileSync(index, 'utf8').replace('after', 'alter'));
    assert.throws(() => prepareBacktrack(dir), /Invalid backtrack index/);
    assert.equal(readFileSync(join(dir, 'live'), 'utf8'), 'safe');
  } finally { removeDir(dir); }
});

test('live writes keep timers and zoom working, detect a second writer and leave recovery receipts intact on failure', async () => {
  const dir = temp(), store = new FileStore(dir).live();
  const memory = await Memory.open(dir, async () => 'summary', { store, warn: () => {} });
  try {
    const inbox = new Inbox(dir);
    let beats = 0;
    const timer = setInterval(() => beats++, 1);
    try {
      for (let i = 0; i < 32; i++) memory.append('tool', `tool ${i}`);
      assert.equal(memory.text(31), 'tool 31');
      await memory.flushWrites();
    } finally { clearInterval(timer); }
    assert.ok(beats > 0); assert.equal(new FileStore(dir).load().entries.length, 32);
    await Promise.all([inbox.recordAsync('first'), inbox.recordAsync('second')]);
    appendFileSync(join(dir, 'main', `${localDay()}.jsonl`), 'external\n');
    await assert.rejects(inbox.recoverAsync(memory), /Another process wrote/);
    const reopened = new Inbox(dir); assert.ok(reopened.claim('first')); assert.ok(reopened.claim('second'));
  } finally { await memory.close(); removeDir(dir); }
});

test('live telemetry coalesces limits and drains ordered ledger batches across concurrent flushes', async () => {
  const dir = temp();
  try {
    beginLimits(dir);
    const ledger = new UsageLedger(dir, assert.fail);
    for (let i = 0; i < 160; i++) {
      ledger.add({ date: new Date().toISOString(), role: 'main', model: 'fixture', id: String(i), usage: emptyUsage() });
      noteLimits(dir, { 'anthropic-ratelimit-unified-5h-utilization': String(i / 200), 'anthropic-ratelimit-unified-5h-reset': '1800000000' });
    }
    noteRefusal(dir, 'rate_limit_error');
    await Promise.all([ledger.flush(), ledger.flush(), endLimits(dir)]);
    assert.deepEqual(new UsageLedger(dir).entries, ledger.entries);
    assert.equal(readLimits(dir)?.limits[0].used, 159 / 200); assert.ok(readLimits(dir)?.refused);
  } finally { await endLimits(dir); removeDir(dir); }
});
