// Exercise automatic main-agent turns and real /backtrack session replacement with local shells only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAssistantMessageEventStream, getCurrentTools, type AssistantMessage } from '@earendil-works/pi-ai';
import { createAgentSession, createAgentSessionRuntime, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
  type AgentSessionRuntime, type CreateAgentSessionRuntimeFactory } from '@earendil-works/pi-coding-agent';
import optchat from '../src/index.ts';
import { createProfile, loadConfig, profilePath, saveConfig } from '../src/profiles.ts';
import { textContent } from '../src/transcript.ts';
import { emptyUsage } from '../src/usage.ts';
import { removeDir } from './support.ts';

for (const rewind of [false, true]) test(rewind ? '/backtrack kills main shell before restoring memory and delivers no stale wake'
  : 'main shell completion starts one idle turn, drains output, and adds no user snapshot', async () => {
  const root = mkdtempSync('/tmp/oc-exec-main-');
  const oldHome = process.env.OPTCHAT_HOME;
  process.env.OPTCHAT_HOME = join(root, 'home');
  let host: AgentSessionRuntime | undefined;
  let runtime: ModelRuntime | undefined;
  try {
    createProfile('fixture');
    const profile = profilePath('fixture'), choice = { provider: 'fixture', model: 'fixture', thinking: 'off' as const };
    saveConfig(profile, { ...loadConfig(profile), compactor: choice, subagent: choice });
    runtime = await ModelRuntime.create({ authPath: join(root, 'auth.json'), modelsPath: null, modelsStorePath: join(root, 'models.json'), refreshOnCreate: false });
    let started = false, drained = false, done = false, wakes = 0, sid = 0;
    const errors: string[] = [], notes: string[] = [];
    runtime.registerProvider('fixture', {
      baseUrl: 'https://invalid.local', apiKey: 'synthetic', api: 'openai-completions',
      models: [{ id: 'fixture', name: 'Synthetic', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 }],
      streamSimple(model, context) {
        const message: AssistantMessage = { role: 'assistant', content: [{ type: 'text', text: 'summary' }], api: model.api,
          provider: model.provider, model: model.id, timestamp: Date.now(), stopReason: 'stop', usage: emptyUsage() };
        if (getCurrentTools(context.messages).some(tool => tool.name === 'exec_command')) {
          if (!started) {
            started = true;
            const cmd = rewind ? `echo $$ > '${join(root, 'pid')}'; sleep 30` : 'sleep 1; echo MAIN_RESULT';
            message.content = [{ type: 'toolCall', id: 'shell', name: 'exec_command', arguments: { cmd, yield_time_ms: 250, on_exit: 'wake' } }];
            message.stopReason = 'toolUse';
          } else {
            const first = context.messages.find(message => message.role === 'toolResult' && message.toolName === 'exec_command');
            if (first) sid = Number(/session_id: (\d+)/.exec(textContent(first.content))?.[1]);
            const completion = context.messages.some(message => message.role === 'user' && textContent(message.content).includes('[unified-exec]'));
            if (completion && !drained) {
              wakes++; drained = true;
              assert.ok(sid);
              message.content = [{ type: 'toolCall', id: 'drain', name: 'write_stdin', arguments: { session_id: sid, chars: '' } }];
              message.stopReason = 'toolUse';
            } else {
              done = drained;
              message.content = [{ type: 'text', text: done ? 'MAIN_DONE' : 'Other work finished; waiting.' }];
            }
          }
        }
        const stream = createAssistantMessageEventStream();
        stream.push({ type: 'done', reason: message.stopReason === 'toolUse' ? 'toolUse' : 'stop', message });
        stream.end(); return stream;
      },
    });
    const modelRuntime = runtime;
    const create: CreateAgentSessionRuntimeFactory = async options => {
      const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, cacheWarming: 'off', retry: { enabled: false } });
      const resourceLoader = new DefaultResourceLoader({ cwd: root, agentDir: options.agentDir, settingsManager,
        noExtensions: true, noContextFiles: true, noSkills: true, noPromptTemplates: true, extensionFactories: [optchat] });
      await resourceLoader.reload();
      const created = await createAgentSession({ modelRuntime, model: modelRuntime.getModel('fixture', 'fixture'), resourceLoader, settingsManager,
        sessionManager: options.sessionManager, sessionStartEvent: options.sessionStartEvent, tools: ['exec_command', 'write_stdin'] });
      return { ...created, services: { cwd: root, agentDir: options.agentDir, modelRuntime, settingsManager, resourceLoader, diagnostics: [] }, diagnostics: [] };
    };
    const manager = SessionManager.inMemory(root); manager.appendCustomEntry('optchat.profile', { name: 'fixture' });
    host = await createAgentSessionRuntime(create, { cwd: root, agentDir: join(root, 'agent'), sessionManager: manager });
    const current = host;
    const bind = async (session: typeof current.session) => {
      const cancelled = async () => ({ cancelled: false });
      await session.bindExtensions({ mode: 'tui', onError: error => errors.push(error.error),
        uiContext: { ...session.extensionRunner.getUIContext(), notify: message => notes.push(message), setEditorText: () => {} },
        commandContextActions: { waitForIdle: () => session.waitForIdle(), newSession: options => current.newSession(options),
          fork: cancelled, navigateTree: cancelled, switchSession: cancelled, reload: async () => {} } });
    };
    current.setRebindSession(bind); await bind(current.session);
    await current.session.prompt('START_EXEC');
    assert.equal(done, false);
    const stack = () => JSON.parse(readFileSync(join(profile, '.backtrack/index.json'), 'utf8')) as string[];
    assert.equal(stack().length, 1);
    if (rewind) {
      const old = current.session.sessionId, pid = Number(readFileSync(join(root, 'pid'), 'utf8'));
      await current.session.prompt('/backtrack');
      assert.notEqual(current.session.sessionId, old, notes.join('\n'));
      assert.throws(() => process.kill(pid, 0), /ESRCH/);
      await new Promise(resolve => setTimeout(resolve, 350));
      assert.equal(wakes, 0);
      assert.equal(current.session.messages.length, 0);
      assert.equal(stack().length, 0);
    } else {
      const deadline = Date.now() + 10000;
      while (!done) { if (Date.now() > deadline) throw new Error('Main did not wake'); await new Promise(resolve => setTimeout(resolve, 10)); }
      await current.session.waitForIdle();
      assert.equal(wakes, 1);
      assert.ok(JSON.stringify(current.session.messages).includes('MAIN_RESULT'));
      assert.equal(stack().length, 1, 'automatic completion must not rotate user backtrack snapshots');
    }
    assert.deepEqual(errors, []);
  } finally {
    await host?.dispose(); await runtime?.dispose();
    if (oldHome === undefined) delete process.env.OPTCHAT_HOME; else process.env.OPTCHAT_HOME = oldHome;
    removeDir(root);
  }
});
