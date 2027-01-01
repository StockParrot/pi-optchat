import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gzipSync, gunzipSync } from 'node:zlib';
import { prepareBacktrack, recoverBacktrack, restoreBacktrack, snapshotBacktrack } from '../src/backtrack.ts';
import { memoryDirectory } from '../src/profiles.ts';
import { removeDir } from './support.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'oc-backtrack-'));
const put = (dir: string, path: string, text: string | Buffer) => { mkdirSync(join(dir, path, '..'), { recursive: true }); writeFileSync(join(dir, path), text); };
const index = (dir: string): string[] => JSON.parse(readFileSync(join(dir, '.backtrack/index.json'), 'utf8'));

test('three full snapshots retain binary images, empty generations, summaries and profile state, then pop the restored future', () => {
  const dir = temp();
  try {
    const generation = 'memories/00000000-0000-0000-0000-000000000000';
    put(dir, 'active-memory.json', JSON.stringify(generation));
    mkdirSync(join(dir, generation, 'main'), { recursive: true });
    put(dir, `${generation}/images/picture.png`, Buffer.from([0, 255, 1, 128]));
    put(dir, `${generation}/tree/day.jsonl`, 'original summaries');
    put(dir, 'config.json', 'original config'); put(dir, 'AGENTS.md', 'original instructions');
    put(dir, 'runs/child.jsonl', 'old child');
    for (let turn = 1; turn <= 4; turn++) {
      snapshotBacktrack(dir, `user ${turn}`);
      put(dir, `${generation}/main/day.jsonl`, `after user ${turn}`);
    }
    assert.equal(index(dir).length, 3);
    assert.ok(readdirSync(join(dir, '.backtrack')).some(name => name.endsWith('.pack')));
    const plan = prepareBacktrack(dir, 3);
    assert.equal(plan.snapshot.input, 'user 2');
    assert.ok(!JSON.stringify(plan.snapshot).includes('.backtrack'), 'no recursive archive copies');
    put(dir, 'new-file.txt', 'discard me'); put(dir, 'config.json', 'changed');
    put(dir, `${generation}/tree/day.jsonl`, 'tainted summaries');
    restoreBacktrack(dir, plan);
    assert.equal(readFileSync(join(dir, `${generation}/main/day.jsonl`), 'utf8'), 'after user 1');
    assert.equal(readFileSync(join(dir, `${generation}/tree/day.jsonl`), 'utf8'), 'original summaries');
    assert.deepEqual(readFileSync(join(dir, `${generation}/images/picture.png`)), Buffer.from([0, 255, 1, 128]));
    assert.equal(readFileSync(join(dir, 'config.json'), 'utf8'), 'original config');
    assert.equal(memoryDirectory(dir), join(dir, generation));
    assert.equal(existsSync(join(dir, 'new-file.txt')), false);
    assert.deepEqual(index(dir), []);
    assert.throws(() => prepareBacktrack(dir), /Only 0/);
    snapshotBacktrack(dir, 'replacement');
    restoreBacktrack(dir, prepareBacktrack(dir));
    assert.equal(readFileSync(join(dir, `${generation}/main/day.jsonl`), 'utf8'), 'after user 1');
  } finally { removeDir(dir); }
});

test('restoring one step preserves older snapshots, and empty memory directories survive', () => {
  const dir = temp();
  try {
    mkdirSync(join(dir, 'main')); snapshotBacktrack(dir, 'first');
    put(dir, 'main/log', 'first'); snapshotBacktrack(dir, 'second');
    put(dir, 'main/log', 'second'); restoreBacktrack(dir, prepareBacktrack(dir));
    assert.equal(prepareBacktrack(dir).snapshot.input, 'first');
    restoreBacktrack(dir, prepareBacktrack(dir));
    assert.ok(existsSync(join(dir, 'main')));
    assert.equal(existsSync(join(dir, 'main/log')), false);
  } finally { removeDir(dir); }
});

test('a restore journal is replayed after interruption, without rewinding git or actual usage', () => {
  const dir = temp();
  try {
    put(dir, '.git/HEAD', 'keep git'); put(dir, 'usage.jsonl', 'usage before'); put(dir, 'limits.json', 'before');
    put(dir, 'main/log', 'clean'); snapshotBacktrack(dir, 'discard');
    const plan = prepareBacktrack(dir);
    put(dir, 'usage.jsonl', 'actual usage'); put(dir, 'limits.json', 'actual limits');
    put(dir, '.backtrack/restore.gz', gzipSync(JSON.stringify(plan)));
    put(dir, 'main/log', 'partial restore'); put(dir, 'new', 'partial future');
    recoverBacktrack(dir); recoverBacktrack(dir);
    assert.equal(readFileSync(join(dir, 'main/log'), 'utf8'), 'clean');
    assert.equal(readFileSync(join(dir, 'usage.jsonl'), 'utf8'), 'actual usage');
    assert.equal(readFileSync(join(dir, 'limits.json'), 'utf8'), 'actual limits');
    assert.equal(readFileSync(join(dir, '.git/HEAD'), 'utf8'), 'keep git');
    assert.equal(existsSync(join(dir, '.backtrack/restore.gz')), false);
    assert.equal(existsSync(join(dir, 'new')), false);
    assert.deepEqual(index(dir), []);
  } finally { removeDir(dir); }
});

test('bad counts, corrupt archives and unsafe paths leave live memory unchanged', () => {
  const dir = temp();
  try {
    put(dir, 'main/log', 'safe');
    for (const count of [0, 4, 1.5, NaN]) assert.throws(() => prepareBacktrack(dir, count), /Use \/backtrack/);
    assert.throws(() => prepareBacktrack(dir), /Only 0/);
    snapshotBacktrack(dir, 'one');
    // Install the gzip format from older releases and exercise its validation too.
    const old = prepareBacktrack(dir).snapshot, id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    put(dir, `.backtrack/${id}.json.gz`, gzipSync(JSON.stringify(old)));
    put(dir, ".backtrack/index.json", JSON.stringify([id]));
    assert.deepEqual(prepareBacktrack(dir).snapshot, old);
    const archive = join(dir, '.backtrack', `${index(dir)[0]}.json.gz`);
    const bytes = readFileSync(archive);
    for (const path of ['../escape', '/absolute', '.git/HEAD', '.backtrack/index.json', 'a/../../escape', 'usage.jsonl', 'bad\\path', 'C:/escape']) {
      const saved = JSON.parse(gunzipSync(bytes).toString('utf8'));
      saved.files.push({ path, data: 'YWJj' }); writeFileSync(archive, gzipSync(JSON.stringify(saved)));
      assert.throws(() => prepareBacktrack(dir), /Invalid backtrack snapshot/);
    }
    writeFileSync(archive, 'corrupt'); assert.throws(() => prepareBacktrack(dir));
    assert.equal(readFileSync(join(dir, 'main/log'), 'utf8'), 'safe');
  } finally { removeDir(dir); }
});

test('symlinks are refused and a save point with active subagents cannot be restored', () => {
  const dir = temp();
  try {
    put(dir, 'main/log', 'safe'); snapshotBacktrack(dir, 'busy', true);
    assert.throws(() => prepareBacktrack(dir), /active subagents/);
    symlinkSync(join(dir, 'main/log'), join(dir, 'alias'));
    assert.throws(() => snapshotBacktrack(dir, 'no'), /symlink or special file/);
    assert.equal(index(dir).length, 1);
  } finally { removeDir(dir); }
});

test('live profile sockets are neither archived nor removed by restore', { skip: process.platform === 'win32' }, async () => {
  // Short path stays below Unix socket limits, even with nested test temp roots.
  const dir = mkdtempSync('/tmp/oc-bt-'), socket = join(dir, 'lock.sock'), server = createServer();
  try {
    await new Promise<void>(resolve => server.listen(socket, resolve));
    snapshotBacktrack(dir, 'one'); restoreBacktrack(dir, prepareBacktrack(dir));
    assert.ok(existsSync(socket));
    assert.ok(server.listening);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); removeDir(dir); }
});
