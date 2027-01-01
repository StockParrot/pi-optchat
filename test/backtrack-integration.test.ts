// Real Pi session replacement with a local fixture provider: no credentials or model calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { createAgentSession, createAgentSessionRuntime, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
  type AgentSessionRuntime, type CreateAgentSessionRuntimeFactory } from '@earendil-works/pi-coding-agent';
import { SnapshotGuard } from '../src/snapshot-guard.ts';
import { Inbox } from '../src/inbox.ts';
import optchat from '../src/index.ts';
import { createProfile, loadConfig, memoryDirectory, profilePath, saveConfig } from '../src/profiles.ts';
import { readMemory } from '../src/memory.ts';
import { textContent } from '../src/transcript.ts';
import { emptyUsage } from '../src/usage.ts';
import { removeDir } from './support.ts';
import { ensureLocalProfile } from '../src/local-profile.ts';

for (const local of [false, true]) test(`/backtrack restores the full ${local ? 'local' : 'global'} main profile and replaces Pi context without asking the model`, async t => {
  const oldMode = process.env.OPTCHAT_INPUT_MODE;
  process.env.OPTCHAT_INPUT_MODE = 'aggressive';
  t.after(() => { if (oldMode === undefined) delete process.env.OPTCHAT_INPUT_MODE; else process.env.OPTCHAT_INPUT_MODE = oldMode; });
  const root = mkdtempSync('/tmp/oc-bti-'), oldHome = process.env.OPTCHAT_HOME;
  process.env.OPTCHAT_HOME = join(root, 'home');
  let host: AgentSessionRuntime | undefined;
  try {
    if (!local) createProfile('fixture');
    const ref = local ? await ensureLocalProfile(root) : 'fixture';
    const profile = profilePath(ref), choice = { provider: 'fixture', model: 'fixture', thinking: 'off' as const };
    saveConfig(profile, { ...loadConfig(profile), compactor: choice, subagent: choice });
    const runtime = await ModelRuntime.create({ authPath: join(root, 'auth.json'), modelsPath: null, modelsStorePath: join(root, 'models.json'), refreshOnCreate: false });
    const sent: string[] = [], errors: string[] = [], notes: string[] = [];
    let editor = '', cancelNext = false;
    let onRequest: (() => void) | undefined;
    runtime.registerProvider('fixture', {
      baseUrl: 'https://invalid.local', apiKey: 'synthetic', api: 'openai-completions',
      models: [{ id: 'fixture', name: 'Fixture', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 }],
      streamSimple(model, context) {
        onRequest?.();
        sent.push(JSON.stringify(context.messages));
        const last = context.messages.at(-1), text = textContent(last && 'content' in last ? last.content : '');
        const message: AssistantMessage = { role: 'assistant', content: [{ type: 'text', text: `ANSWER:${text}` }], api: model.api,
          provider: model.provider, model: model.id, timestamp: Date.now(), stopReason: 'stop', usage: emptyUsage() };
        const stream = createAssistantMessageEventStream();
        stream.push({ type: 'done', reason: 'stop', message }); stream.end(); return stream;
      },
    });
    const create: CreateAgentSessionRuntimeFactory = async options => {
      const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, cacheWarming: 'off', retry: { enabled: false } });
      const resourceLoader = new DefaultResourceLoader({ cwd: root, agentDir: options.agentDir, settingsManager,
        noExtensions: true, noContextFiles: true, noSkills: true, noPromptTemplates: true, extensionFactories: [optchat] });
      await resourceLoader.reload();
      const created = await createAgentSession({ modelRuntime: runtime, model: runtime.getModel('fixture', 'fixture'), resourceLoader, settingsManager,
        sessionManager: options.sessionManager, sessionStartEvent: options.sessionStartEvent, tools: [] });
      return { ...created, services: { cwd: root, agentDir: options.agentDir, modelRuntime: runtime, settingsManager, resourceLoader, diagnostics: [] }, diagnostics: [] };
    };
    const manager = SessionManager.inMemory(root); manager.appendCustomEntry('optchat.profile', { name: ref });
    host = await createAgentSessionRuntime(create, { cwd: root, agentDir: join(root, 'agent'), sessionManager: manager });
    const current = host;
    const bind = async (session: typeof current.session) => {
      const cancelled = async () => ({ cancelled: false });
      await session.bindExtensions({ mode: 'tui', onError: error => { errors.push(error.error); },
        uiContext: { ...session.extensionRunner.getUIContext(), notify: message => { notes.push(message); }, setEditorText: text => { editor = text; } },
        commandContextActions: { waitForIdle: () => session.waitForIdle(), newSession: options => cancelNext ? Promise.resolve({ cancelled: true }) : current.newSession(options),
          fork: cancelled, navigateTree: cancelled, switchSession: cancelled, reload: async () => {} } });
    };
    current.setRebindSession(bind); await bind(current.session);
    const ask = (text: string) => current.session.prompt(text);
    const stack = () => JSON.parse(readFileSync(join(profile, '.backtrack/index.json'), 'utf8')) as string[];
    // Stop the checkpoint inside the real guard. The first provider request
    // must start anyway, but the input must not contaminate its own snapshot.
    const capture = SnapshotGuard.prototype.capture;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const mock = t.mock.method(SnapshotGuard.prototype, 'capture', function<T>(this: SnapshotGuard, work: () => Promise<T>) {
      return capture.call(this, async () => { await held; return work(); });
    });
    let started = false, timedOut = false;
    onRequest = () => { started = true; release(); };
    const timeout = setTimeout(() => { timedOut = true; release(); }, 4000);
    try { await ask('KEEP_THIS'); } finally { clearTimeout(timeout); release(); mock.mock.restore(); onRequest = undefined; }
    assert.ok(started && sent.length && !timedOut, 'first inference must not wait for the disk');
    assert.equal(stack().length, 1);
    await ask('DELETE_THIS');
    assert.equal(stack().length, 2);
    const userBoundaries = stack();
    await current.session.sendCustomMessage({ customType: 'fixture-report', content: 'AUTOMATIC_TAINT', display: false }, { triggerTurn: true });
    assert.deepEqual(stack(), userBoundaries, 'automatic report turns do not consume user save points');
    writeFileSync(join(profile, 'AGENTS.md'), 'TAINTED_INSTRUCTIONS');
    const oldId = current.session.sessionId, calls = sent.length;
    await ask('/backtrack');
    assert.notEqual(current.session.sessionId, oldId);
    assert.equal(current.session.state.messages.length, 0, 'no discarded exchange survives in Pi state');
    assert.equal(sent.length, calls, 'the command makes no model call');
    assert.equal(editor, 'DELETE_THIS');
    assert.doesNotMatch(readFileSync(join(profile, 'AGENTS.md'), 'utf8'), /TAINTED/);
    assert.equal(stack().length, 1);
    await ask('REPLACEMENT');
    assert.match(sent.at(-1)!, /KEEP_THIS/);
    assert.doesNotMatch(sent.at(-1)!, /DELETE_THIS|TAINTED|AUTOMATIC_TAINT/);
    const memory = await readMemory(memoryDirectory(profile));
    assert.doesNotMatch(memory.entries().map(e => memory.text(e.i)).join('\n'), /DELETE_THIS/);
    // Commands aren't user-message boundaries, and a rejected command doesn't rotate history.
    const before = stack(); await ask('/backtrack 4'); assert.deepEqual(stack(), before);
    assert.match(notes.at(-1)!, /Use \/backtrack/);
    await ask('THIRD'); await ask('FOURTH');
    assert.equal(stack().length, 3);
    await ask('/backtrack 3');
    assert.equal(editor, 'REPLACEMENT');
    assert.deepEqual(stack(), []);
    await ask('CLEAN_FUTURE');
    assert.match(sent.at(-1)!, /KEEP_THIS/);
    assert.doesNotMatch(sent.at(-1)!, /DELETE_THIS|REPLACEMENT|THIRD|FOURTH/);
    // If another extension cancels session replacement, don't answer from the
    // old contaminated Pi context. The restored profile can be reopened safely.
    cancelNext = true;
    await ask('/backtrack');
    assert.match(notes.at(-1)!, /Start \/new or restart Pi/);
    const beforeBlocked = sent.length;
    await ask('MUST_NOT_LEAK'); assert.equal(sent.length, beforeBlocked);
    cancelNext = false;
    await current.newSession({ setup: async manager => { manager.appendCustomEntry('optchat.profile', { name: ref }); } });
    await ask('AFTER_REOPEN');
    assert.doesNotMatch(sent.at(-1)!, /CLEAN_FUTURE|MUST_NOT_LEAK/);
    // A failed background receipt must be visible and block the next send.
    const broken = t.mock.method(Inbox.prototype, 'recordAsync', async () => { throw new Error('fixture disk full'); }, { times: 1 });
    await ask('FAIL_SAVE'); broken.mock.restore();
    assert.ok(notes.some(note => note.includes('fixture disk full')));
    const count = sent.length; await ask('BLOCK_AFTER_ERROR'); assert.equal(sent.length, count);
    assert.deepEqual(errors, []);
  } finally {
    await host?.dispose();
    if (oldHome === undefined) delete process.env.OPTCHAT_HOME; else process.env.OPTCHAT_HOME = oldHome;
    removeDir(root);
  }
});
