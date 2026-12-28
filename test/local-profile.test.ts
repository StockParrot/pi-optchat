// Local profiles use independent project data, shared editable seeds and an exclusive identity registry.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { ensureLocalProfile, initializeLocalConfig, localConfigPath, localProfilePath } from '../src/local-profile.ts';
import { createProfile, defaults, listProfiles, loadConfig, lockProfile, profileOwner, profilePath, profileSocket, saveConfig, SOCKET_PATH_LIMIT } from '../src/profiles.ts';
import { removeDir } from './support.ts';

function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync('/tmp/oc-local-')), home = join(root, 'home');
  const project = (name: string) => { const dir = join(root, name); fs.mkdirSync(dir, { recursive: true }); return dir; };
  const config = initializeLocalConfig(home);
  return { root, home, project, config, cleanup: () => { mock.restoreAll(); syncBuiltinESMExports(); removeDir(root); } };
}

test('project data and identity stay local, global profiles remain global, and reopening never rerolls the persona', async () => {
  const f = fixture();
  try {
    createProfile('ranger', f.home); createProfile('exec', f.home);
    const folder = f.project('project with spaces'), dir = await ensureLocalProfile(folder, f.home);
    assert.equal(dir, localProfilePath(folder));
    assert.equal(profilePath(dir, f.home), dir);
    const config = loadConfig(dir), text = fs.readFileSync(join(dir, 'AGENTS.md'), 'utf8');
    assert.match(config.profileName!, /^[A-Za-z]+ [A-Za-z]+$/);
    assert.match(config.profileUUID!, /^[a-f0-9-]{36}$/);
    assert.match(config.profileColor!, /^#[A-F0-9]{6}$/);
    assert.equal(text.split(/\r?\n/, 1)[0], `# ${config.profileName}`);
    assert.ok(!text.includes('{{') && !text.includes('(if man)') && !text.includes('(if woman)'));
    assert.deepEqual(listProfiles(f.home), ['exec', 'ranger']);
    assert.equal(config.meatyBudget, 100000);
    assert.equal(config.meatyExchange, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(join(f.config, 'registry.json'), 'utf8'))[config.profileName!], { folder, profileUUID: config.profileUUID });
    fs.writeFileSync(join(dir, 'personal-note'), 'keep');
    fs.writeFileSync(join(f.config, 'AGENTSgen.md'), 'Changed matrix {{shoes}}');
    assert.equal(await ensureLocalProfile(folder, f.home), dir);
    assert.deepEqual(loadConfig(dir), config);
    assert.equal(fs.readFileSync(join(dir, 'AGENTS.md'), 'utf8'), text);
    assert.equal(fs.readFileSync(join(dir, 'personal-note'), 'utf8'), 'keep');
    const other = await ensureLocalProfile(f.project('other'), f.home);
    assert.notEqual(loadConfig(other).profileName, config.profileName);
    assert.notEqual(loadConfig(other).profileUUID, config.profileUUID);
    assert.match(fs.readFileSync(join(other, 'AGENTS.md'), 'utf8'), /^Changed matrix /);
    saveConfig(dir, { ...loadConfig(dir), meatyBudget: 456 });
    assert.equal(loadConfig(dir).profileUUID, config.profileUUID, 'config changes retain identity');
  } finally { f.cleanup(); }
});

test('seed edits survive initialization, new fill keys work, and missing seed files alone are restored', async () => {
  const f = fixture();
  try {
    fs.writeFileSync(join(f.config, 'fills.json'), JSON.stringify({ pendant: ['sea glass'] }));
    fs.writeFileSync(join(f.config, 'AGENTSgen.md'), '{{profileName}} wears {{pendant}}.');
    fs.unlinkSync(join(f.config, 'README.md'));
    initializeLocalConfig(f.home);
    assert.ok(fs.existsSync(join(f.config, 'README.md')));
    const dir = await ensureLocalProfile(f.project('new'), f.home);
    assert.equal(fs.readFileSync(join(dir, 'AGENTS.md'), 'utf8'), `${loadConfig(dir).profileName} wears sea glass.`);
    assert.throws(() => createProfile('optid_config', f.home), /reserved/);
    assert.throws(() => createProfile('local', f.home), /reserved/);
  } finally { f.cleanup(); }
});

test('names are never recycled and exhaustion can be resolved by extending a list', async () => {
  const f = fixture();
  try {
    fs.writeFileSync(join(f.config, 'names.json'), '["Robin"]');
    fs.writeFileSync(join(f.config, 'colors.json'), '{"Blue":"#0029FF"}');
    const first = await ensureLocalProfile(f.project('first'), f.home);
    assert.equal(loadConfig(first).profileName, 'Blue Robin');
    const next = f.project('next');
    await assert.rejects(ensureLocalProfile(next, f.home), /All local profile names/);
    assert.ok(!fs.existsSync(join(next, 'optid')));
    fs.writeFileSync(join(f.config, 'names.json'), '["Robin", "Jay"]');
    assert.equal(loadConfig(await ensureLocalProfile(next, f.home)).profileName, 'Blue Jay');
  } finally { f.cleanup(); }
});

test('moved identities keep their UUID; copied identities cannot steal another live profile name', async () => {
  const f = fixture();
  try {
    const first = f.project('first'), dir = await ensureLocalProfile(first, f.home), identity = loadConfig(dir);
    const copy = f.project('copy'); fs.cpSync(dir, join(copy, 'optid'), { recursive: true });
    await assert.rejects(ensureLocalProfile(copy, f.home), /already registered/);
    assert.deepEqual(loadConfig(join(copy, 'optid')), identity, 'refusal changes no profile data');
    removeDir(copy);
    const moved = join(f.root, 'moved'); fs.renameSync(first, moved);
    assert.equal(loadConfig(await ensureLocalProfile(moved, f.home)).profileUUID, identity.profileUUID);
    assert.equal(JSON.parse(fs.readFileSync(join(f.config, 'registry.json'), 'utf8'))[identity.profileName!].folder, moved);
  } finally { f.cleanup(); }
});

test('bare optid folders, invalid identities, damaged registry and bad templates are never overwritten', async () => {
  const f = fixture();
  try {
    const folder = f.project('bare'), dir = join(folder, 'optid'); fs.mkdirSync(dir);
    fs.writeFileSync(join(dir, 'note'), 'mine');
    await assert.rejects(ensureLocalProfile(folder, f.home));
    assert.deepEqual(fs.readdirSync(dir), ['note']);
    saveConfig(dir, defaults);
    await assert.rejects(ensureLocalProfile(folder, f.home), /not a local OptChat profile/);
    const next = f.project('bad-template');
    fs.writeFileSync(join(f.config, 'AGENTSgen.md'), '{{missing}}');
    await assert.rejects(ensureLocalProfile(next, f.home), /Unknown persona fill/);
    assert.ok(!fs.existsSync(join(next, 'optid')));
    fs.writeFileSync(join(f.config, 'registry.json'), '{broken');
    await assert.rejects(ensureLocalProfile(next, f.home), SyntaxError);
    assert.ok(!fs.existsSync(join(next, 'optid')));
  } finally { f.cleanup(); }
});

test('failed profile writes release the name and leave no incomplete optid', async () => {
  const f = fixture();
  try {
    const project = f.project('retry'), original = fs.renameSync;
    const mocked = mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === join(project, 'optid/AGENTS.md')) throw new Error('injected failure');
      return original(from, to);
    });
    syncBuiltinESMExports();
    await assert.rejects(ensureLocalProfile(project, f.home), /injected failure/);
    assert.ok(!fs.existsSync(join(project, 'optid')));
    assert.deepEqual(JSON.parse(fs.readFileSync(join(f.config, 'registry.json'), 'utf8')), {});
    mocked.mock.restore(); syncBuiltinESMExports();
    assert.ok(fs.existsSync(await ensureLocalProfile(project, f.home)));
  } finally { f.cleanup(); }
});

test('the shared registry lock serializes creators and a retry succeeds after release', async () => {
  const f = fixture();
  try {
    const unlock = await lockProfile(f.config, 'another creator');
    const project = f.project('wait');
    try { await assert.rejects(ensureLocalProfile(project, f.home), /being registered/); }
    finally { await unlock(); }
    assert.ok(fs.existsSync(await ensureLocalProfile(project, f.home)));
  } finally { f.cleanup(); }
});

test('deep project paths get short canonical sockets, including through aliases, and spaced persona names report their owner', async () => {
  const f = fixture();
  try {
    const folder = f.project('a'.repeat(140)), dir = await ensureLocalProfile(folder, f.home);
    const alias = join(f.root, 'alias'); fs.symlinkSync(folder, alias);
    assert.equal(localProfilePath(alias), dir);
    assert.equal(profileSocket(join(alias, 'optid')), profileSocket(dir));
    assert.ok(Buffer.byteLength(profileSocket(dir)) <= SOCKET_PATH_LIMIT);
    const identity = loadConfig(dir), unlock = await lockProfile(dir, `${identity.profileName} · PID 42 · test · ${folder}`);
    try {
      assert.equal((await profileOwner(dir))?.profile, identity.profileName);
      await assert.rejects(lockProfile(dir, 'other'), /Profile already running/);
    } finally { await unlock(); }
  } finally { f.cleanup(); }
});
