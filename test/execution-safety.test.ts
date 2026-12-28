// Local policy beyond the upstream suite: archive safety, ownership, reset and no native PTY loading.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { OutputArchives } from '../src/unified-exec/output-archive.ts';
import { makeHarness } from './unified-exec/wake-e2e.test.ts';
import { collectOutputUntilDeadline, COLLECT_MAX_BYTES } from '../src/unified-exec/collect.ts';
import { HeadTailBuffer } from '../src/unified-exec/head-tail-buffer.ts';
import { Gate, Notify } from '../src/unified-exec/notify.ts';

test('archives are private, bounded, explicitly partial and pruned only after the process finishes', async () => {
  const failures: string[] = [];
  const archives = new OutputArchives(2048, 4096);
  const a = archives.create(message => failures.push(message));
  a.write(Buffer.alloc(10000, 65));
  await a.close();
  // Windows inherits ACLs from the temporary directory; stat.mode cannot describe those ACLs.
  assert.equal(dirname(dirname(a.path)), tmpdir());
  if (process.platform !== 'win32') {
    assert.equal(statSync(a.path).mode & 0o777, 0o600);
    assert.equal(statSync(dirname(a.path)).mode & 0o777, 0o700);
  }
  assert.ok(statSync(a.path).size <= 2048);
  assert.match(readFileSync(a.path, 'utf8'), /archive incomplete/);
  assert.equal(failures.length, 1);
  const b = archives.create(message => failures.push(message));
  b.write(Buffer.alloc(1500, 66));
  // a is closed on disk but its process is still alive: it cannot be pruned.
  assert.throws(() => archives.create(() => {}), /occupied by live jobs/);
  await a.finish();
  const c = archives.create(() => {});
  await c.close(); // async open waits for pruning; create() no longer unlinks on Pi's thread
  assert.throws(() => statSync(a.path), /ENOENT/);
  await b.finish(); await c.finish();
});

test('slow-disk queue is bounded independently of the disk quota', async () => {
  const failures: string[] = [];
  const archive = new OutputArchives().create(message => failures.push(message));
  archive.write(Buffer.alloc(1024 * 1024));
  await archive.finish();
  assert.ok(statSync(archive.path).size < 1024);
  assert.match(failures[0], /backpressure/);
});

test('a noisy attached command cannot bypass retention by repeatedly draining the session buffer', async () => {
  const buffer = new HeadTailBuffer(64 * 1024), outputNotify = new Notify(), outputClosed = new Gate();
  const exited = new AbortController();
  const collecting = collectOutputUntilDeadline({ buffer, outputNotify, outputClosed, exited: exited.signal, deadlineMs: Date.now() + 10000 });
  for (let i = 0; i < 192; i++) {
    buffer.pushChunk(Buffer.alloc(16 * 1024, i % 128));
    outputNotify.notifyAll();
    await new Promise(resolve => setImmediate(resolve));
  }
  outputClosed.close(); exited.abort(); outputNotify.notifyAll();
  const result = await collecting;
  assert.ok(result.bytes.length <= COLLECT_MAX_BYTES + 512);
  assert.ok(result.omittedBytes >= 2 * 1024 * 1024);
  assert.match(Buffer.from(result.bytes).toString(), /bytes omitted/);
});

test('profile/backtrack reset kills jobs, disarms wakes, and permits new commands without resurrecting old ones', async () => {
  const completions: string[] = [], pending: number[] = [];
  const h = makeHarness({ completed: content => completions.push(content), pendingChanged: count => pending.push(count) });
  const started = await h.call('exec_command', { cmd: 'sleep 30', yield_time_ms: 250, on_exit: 'wake' });
  assert.ok(started.details.session_id);
  assert.equal(pending.at(-1), 1);
  await h.control.cancelAll();
  assert.equal(pending.at(-1), 0);
  assert.deepEqual(completions, []);
  const inventory = await h.call('list_sessions', {});
  assert.equal(inventory.details.active_count, 0);
  const fresh = await h.call('exec_command', { cmd: 'echo fresh', yield_time_ms: 1000 });
  assert.equal(fresh.details.exit_code, 0);
  assert.match(fresh.details.output, /fresh/);
  assert.deepEqual(completions, []);
});

test('portable PTY request fails clearly, and one instance cannot use another instance session handle', async () => {
  const a = makeHarness(), b = makeHarness();
  await assert.rejects(a.call('exec_command', { cmd: 'echo never', tty: true }), /pipes only/);
  const started = await a.call('exec_command', { cmd: 'sleep 30', yield_time_ms: 250 });
  await assert.rejects(b.call('write_stdin', { session_id: started.details.session_id, chars: '' }), /unknown session_id/);
  await a.control.cancelAll();
});

test('relative workdir resolves against the agent project, not the Pi host process directory', async () => {
  const root = mkdtempSync(join(tmpdir(), 'exec-cwd-'));
  mkdirSync(join(root, 'sub'));
  // Read a relative file to verify the child's actual cwd, independent of Git Bash's /tmp mapping.
  writeFileSync(join(root, 'sub', 'cwd-marker'), 'in project subdir');
  const h = makeHarness({}, root);
  const result = await h.call('exec_command', { cmd: 'node -p "require(\'fs\').readFileSync(\'cwd-marker\', \'utf8\')"', workdir: 'sub', yield_time_ms: 1000 });
  assert.equal(result.details.cwd, join(root, 'sub'));
  assert.equal(result.details.output.trim(), 'in project subdir');
});

test('explicit kill force-stops resistant jobs and suppresses wake', async () => {
  const completions: string[] = [];
  const h = makeHarness({ completed: content => completions.push(content) });
  const started = await h.call('exec_command', { cmd: "trap '' TERM; echo READY; while :; do sleep 1; done", yield_time_ms: 250, on_exit: 'wake' });
  assert.match(started.details.output, /READY/);
  const killed = await h.call('kill_session', { session_id: started.details.session_id });
  assert.equal(killed.details.killed, true);
  // Windows starts with taskkill /T /F; only POSIX needs a second signal.
  assert.equal(killed.details.escalated, process.platform !== 'win32');
  assert.deepEqual(completions, []);
});

test('shutdown kills inherited-pipe descendants even after the launching shell has exited', async () => {
  const h = makeHarness();
  const started = await h.call('exec_command', { cmd: 'sleep 30 & echo LAUNCHED', yield_time_ms: 250, on_exit: 'wake' });
  assert.ok(started.details.session_id);
  assert.match(started.details.note, /shell has exited/);
  await h.control.cancelAll();
  assert.equal((await h.call('list_sessions', {})).details.active_count, 0);
  assert.deepEqual(h.sentMessages, []);
});
