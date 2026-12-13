// Real SDK children, real local processes, synthetic model: no provider traffic or paid calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { createAgentSession, ModelRegistry, ModelRuntime } from '@earendil-works/pi-coding-agent';
import { Children } from '../src/agents.ts';
import { Memory } from '../src/memory.ts';
import { textContent } from '../src/transcript.ts';
import { emptyUsage } from '../src/usage.ts';
import { removeDir } from './support.ts';

async function until(condition: () => boolean) {
  const deadline = Date.now() + 10000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for background execution');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'oc-execution-'));
  process.env.PI_CODING_AGENT_DIR = join(dir, 'agent');
  const memory = new Memory(join(dir, 'profile'), async input => input.source.slice(0, 100), () => {});
  const reports: string[] = [], errors: string[] = [], wakes: string[] = [];
  const runtime = await ModelRuntime.create({ authPath: join(dir, 'auth.json'), modelsPath: null, modelsStorePath: join(dir, 'models.json'), refreshOnCreate: false });
  runtime.registerProvider('execution-fixture', {
    baseUrl: 'https://invalid.local', apiKey: 'synthetic', api: 'openai-completions',
    models: [{ id: 'child', name: 'Synthetic', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 }],
    streamSimple(model, context) {
      const task = textContent(context.messages.find(message => message.role === 'user')?.content).split('Your task:\n').at(-1)!;
      const results = context.messages.filter(message => message.role === 'toolResult');
      const first = results.find(message => message.toolName === 'exec_command');
      const notification = context.messages.find(message => message.role === 'user' && textContent(message.content).startsWith('[unified-exec]'));
      const drained = results.some(message => message.toolName === 'write_stdin');
      const message: AssistantMessage = { role: 'assistant', content: [{ type: 'text', text: drained ? `FINISHED ${task}` : 'Other work finished; waiting for the shell.' }],
        api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), stopReason: 'stop', usage: emptyUsage() };
      if (!first) {
        // The stop fixture leaves PID evidence. Ordinary siblings return distinct output.
        const command = task === 'stop' ? `echo $$ > '${join(dir, 'pid')}'; sleep 30` : `sleep 1; echo result-${task}`;
        message.content = [{ type: 'toolCall', id: 'start-shell', name: 'exec_command', arguments: { cmd: command, yield_time_ms: 250, on_exit: 'wake' } }];
        message.stopReason = 'toolUse';
      } else if (notification && !drained) {
        const sid = Number(/session_id: (\d+)/.exec(textContent(first.content))?.[1]);
        assert.ok(sid);
        const content = textContent(notification.content);
        wakes.push(`${task}:${content}`);
        message.content = [{ type: 'toolCall', id: 'drain-shell', name: 'write_stdin', arguments: { session_id: sid, chars: '' } }];
        message.stopReason = 'toolUse';
      }
      const stream = createAssistantMessageEventStream();
      stream.push({ type: 'start', partial: message });
      stream.push({ type: 'done', reason: message.stopReason === 'toolUse' ? 'toolUse' : 'stop', message });
      stream.end();
      return stream;
    },
  });
  const children = new Children(memory, new ModelRegistry(runtime), () => ({ provider: 'execution-fixture', model: 'child', thinking: 'off' }), () => '',
    async text => { reports.push(text); }, text => errors.push(text), join(dir, 'profile'),
    { createSession: options => createAgentSession({ ...options, modelRuntime: runtime }) });
  return { dir, children, reports, errors, wakes, async close() { await children.close(); await memory.close(); await runtime.dispose(); removeDir(dir); } };
}

test('siblings keep working and wait without a model call; each shell wakes only its owner exactly once', async () => {
  const f = await fixture();
  try {
    const ids = await f.children.spawn([{ task: 'alpha' }, { task: 'beta' }], f.dir);
    await until(() => ids.every(id => f.children.history.records.get(id)?.state === 'waiting'));
    assert.equal(f.reports.length, 0, 'a background shell must prevent a premature final report');
    for (const id of ids) assert.ok(f.children.live(id)?.session.getActiveToolNames().includes('bash'), 'bash remains available');
    await until(() => !f.children.active);
    assert.equal(f.reports.length, 2);
    assert.equal(f.wakes.length, 2);
    for (const [i, task] of ['alpha', 'beta'].entries()) {
      const transcript = JSON.stringify(f.children.transcript(ids[i]));
      assert.ok(transcript.includes(`result-${task}`));
      assert.ok(!transcript.includes(`result-${task === 'alpha' ? 'beta' : 'alpha'}`), 'no sibling output leaks');
      assert.match(f.children.history.records.get(ids[i])?.report ?? '', new RegExp(`FINISHED ${task}`));
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('stopping a waiting child kills its process group and suppresses completion/resurrection', async () => {
  const f = await fixture();
  try {
    const [id] = await f.children.spawn([{ task: 'stop' }], f.dir);
    await until(() => f.children.history.records.get(id)?.state === 'waiting' && existsSync(join(f.dir, 'pid')));
    const pid = Number(readFileSync(join(f.dir, 'pid'), 'utf8').trim());
    await f.children.stop(id);
    await until(() => !f.children.active);
    await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } });
    assert.equal(f.children.history.records.get(id)?.state, 'stopped');
    assert.deepEqual(f.wakes, []);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
