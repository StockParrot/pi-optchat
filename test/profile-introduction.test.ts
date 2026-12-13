import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import optchat from '../src/index.ts';
import { loadConfig, profileIntroduction, saveConfig } from '../src/profiles.ts';
import { ensureLocalProfile } from '../src/local-profile.ts';
import { removeDir } from './support.ts';

const introduction = '# Teal Merlin\n\nYou are Teal Merlin: all-rounder.\n\nYour hair is teal. ' + 'An unabridged description. '.repeat(40);

test('the introduction keeps three nonempty lines intact, including CRLF and short files', () => {
  assert.equal(profileIntroduction('Teal Merlin', introduction + '\n\nPrivate fourth line'),
    'Teal Merlin\n\n# Teal Merlin\n\nYou are Teal Merlin: all-rounder.\n\n' + introduction.split('\n').at(-1));
  assert.equal(profileIntroduction('Bird', '\r\n# Bird\r\n \r\nHello\r\nThird\r\nFourth'), 'Bird\n\n# Bird\n\nHello\n\nThird');
  assert.equal(profileIntroduction('Bird', '\n\n'), 'Bird');
  assert.equal(profileIntroduction('Bird', '# Bird'), 'Bird\n\n# Bird');
});

test('opening a local persona introduces it only in TUI, once, without a session message or memory entry', async () => {
  const root = mkdtempSync('/tmp/oc-intro-');
  const runtime = await ModelRuntime.create({ authPath: join(root, 'auth.json'), modelsPath: null,
    modelsStorePath: join(root, 'models.json'), refreshOnCreate: false });
  runtime.registerProvider('fixture', { baseUrl: 'https://invalid.local', apiKey: 'synthetic', api: 'openai-completions',
    models: [{ id: 'plain', name: 'plain', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 }] });
  try {
    for (const mode of ['tui', 'rpc', 'print', 'json'] as const) {
      const cwd = join(root, mode), dir = join(cwd, 'optid');
      mkdirSync(dir, { recursive: true });
      // Use a registered local identity, just as the real profile menu does.
      // Remove the empty placeholder so creation can claim it exclusively.
      removeDir(dir);
      await ensureLocalProfile(cwd);
      const choice = { provider: 'fixture', model: 'plain', thinking: 'off' } as const;
      saveConfig(dir, { ...loadConfig(dir), compactor: choice, subagent: choice });
      writeFileSync(join(dir, 'AGENTS.md'), introduction + '\n\nPrivate fourth line');
      const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, cacheWarming: 'off' });
      const loader = new DefaultResourceLoader({ cwd, agentDir: join(root, 'agent'), settingsManager,
        noExtensions: true, noContextFiles: true, noSkills: true, noPromptTemplates: true, extensionFactories: [optchat] });
      await loader.reload();
      const manager = SessionManager.inMemory(cwd);
      manager.appendCustomEntry('optchat.profile', { name: dir });
      const { session } = await createAgentSession({ modelRuntime: runtime, model: runtime.getModel('fixture', 'plain'),
        resourceLoader: loader, settingsManager, sessionManager: manager });
      try {
        const notifications: string[] = [];
        const uiContext = { ...session.extensionRunner.getUIContext(), notify: (text: string) => { notifications.push(text); } };
        await session.bindExtensions({ uiContext, mode });
        // Bind twice as RPC session switches can: an already-open profile must
        // not print the introduction again or append anything to model history.
        await session.bindExtensions({ uiContext, mode });
        const previews = notifications.filter(text => text.includes('# Teal Merlin'));
        assert.equal(previews.length, mode === 'tui' ? 1 : 0, mode);
        if (mode === 'tui') {
          assert.ok(previews[0].endsWith(introduction.split('\n').at(-1)!));
          assert.ok(!previews[0].includes('Private fourth line'));
        }
        assert.equal(session.messages.length, 0, 'UI notifications are not model messages');
        if (mode !== 'rpc') assert.ok(notifications.some(text => text.includes('0 messages')), 'startup adds no memory entry');
      } finally {
        await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
        session.dispose();
      }
    }
  } finally { removeDir(root); }
});
