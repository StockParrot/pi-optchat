// One durable profile in <project>/optid, with installation-wide editable seeds and a name registry.
import { randomInt, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { record } from './core/cache.ts';
import { dataHome, defaults, loadConfig, lockProfile, ProfileBusyError, saveConfig, type ProfileIdentity } from './profiles.ts';
import { readFills, renderPersona } from './persona.ts';
import { atomicWrite } from './store.ts';

/** The current project only: no ancestor lookup and no creation merely for displaying the picker. */
export const localProfilePath = (cwd: string) => join(realpathSync(cwd), 'optid');
export const localConfigPath = (home = dataHome()) => join(home, 'profiles', 'optid_config');
const SEEDS = ['names.json', 'colors.json', 'fills.json', 'AGENTSgen.md', 'README.md', 'registry.json'] as const;

/** Seed missing editable files only; upgrades never replace the user's templates or lists. */
export function initializeLocalConfig(home = dataHome()): string {
  const dir = localConfigPath(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const file of SEEDS) {
    const target = join(dir, file);
    try { writeFileSync(target, readFileSync(new URL(`../src/profile-seeds/${file}`, import.meta.url)), { flag: 'wx', mode: 0o600 }); }
    catch (error) { if (!record(error) || error.code !== 'EEXIST') throw error; }
  }
  return dir;
}

type Registration = { folder: string; profileUUID: string };
type Registry = Record<string, Registration>;
function readRegistry(file: string): Registry {
  if (!existsSync(file)) return Object.create(null) as Registry;
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!record(value) || !Object.entries(value).every(([name, entry]) => name.trim() && record(entry)
    && typeof entry.folder === 'string' && typeof entry.profileUUID === 'string')) throw new Error(`Invalid local profile registry: ${file}`);
  return value as Registry;
}

/** Called with the registry lock held: moving a profile is fine, copying its identity to a second live folder is refused. */
function register(registry: Registry, identity: ProfileIdentity, folder: string) {
  const old = Object.hasOwn(registry, identity.profileName) ? registry[identity.profileName] : undefined;
  if (old && (old.profileUUID !== identity.profileUUID || resolve(old.folder) !== folder && existsSync(join(old.folder, 'optid'))))
    throw new Error(`Local identity ${identity.profileName} is already registered in ${old.folder}. Resolve the duplicate in optid_config/registry.json.`);
  const duplicate = Object.entries(registry).find(([name, value]) => name !== identity.profileName && value.profileUUID === identity.profileUUID);
  if (duplicate) throw new Error(`This profileUUID is already registered as ${duplicate[0]}.`);
  registry[identity.profileName] = { folder, profileUUID: identity.profileUUID };
}

/** Validate the full identity on disk; a bare folder or damaged config must never be silently replaced. */
function localIdentity(dir: string): ProfileIdentity {
  const config = loadConfig(dir);
  if (!config.profileName || !config.profileUUID || !config.profileColor || !config.profileColorName)
    throw new Error(`${dir} exists but is not a local OptChat profile: its config needs profileName, profileUUID, profileColor and profileColorName.`);
  if (!existsSync(join(dir, 'AGENTS.md'))) throw new Error(`Local profile is missing ${dir}/AGENTS.md. Restore it before opening this profile.`);
  return { profileName: config.profileName, profileUUID: config.profileUUID, profileColor: config.profileColor, profileColorName: config.profileColorName };
}

/** Create or register an existing local profile. Directory claims and the shared registry are serialized across Pi processes. */
export async function ensureLocalProfile(cwd: string, home = dataHome()): Promise<string> {
  const dir = localProfilePath(cwd), folder = dirname(dir), configDir = localConfigPath(home);
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const unlock = await lockProfile(configDir, 'OptChat local identity registry').catch((error: unknown) => {
    if (error instanceof ProfileBusyError) throw new Error('Another local profile is being registered. Try again shortly.');
    throw error;
  });
  try {
    initializeLocalConfig(home);
    const registryFile = join(configDir, 'registry.json'), registry = readRegistry(registryFile);
    if (existsSync(dir)) {
      const before = JSON.stringify(registry);
      register(registry, localIdentity(dir), folder);
      if (JSON.stringify(registry) !== before) atomicWrite(registryFile, JSON.stringify(registry, null, 2) + '\n');
      return dir;
    }
    const names: unknown = JSON.parse(readFileSync(join(configDir, 'names.json'), 'utf8'));
    const colors: unknown = JSON.parse(readFileSync(join(configDir, 'colors.json'), 'utf8'));
    if (!Array.isArray(names) || !names.length || !names.every(name => typeof name === 'string' && /^[A-Za-z][A-Za-z -]*$/.test(name)))
      throw new Error('names.json must be a nonempty list of names.');
    if (!record(colors) || !Object.keys(colors).length || !Object.entries(colors).every(([color, hex]) => /^[A-Za-z][A-Za-z -]*$/.test(color) && typeof hex === 'string' && /^#[a-f0-9]{6}$/i.test(hex)))
      throw new Error('colors.json must map color names to #RRGGBB strings.');
    // Draw from unused combinations directly: no retry loop that can hang near exhaustion.
    const available = Object.entries(colors).flatMap(([color, hex]) => names.flatMap((name: string) =>
      Object.hasOwn(registry, `${color} ${name}`) ? [] : [{ name, color, hex: hex as string }]));
    if (!available.length) throw new Error('All local profile names are registered. Add names or colors in optid_config.');
    const { name, color, hex } = available[randomInt(available.length)];
    const identity: ProfileIdentity = { profileName: `${color} ${name}`, profileUUID: randomUUID(), profileColor: hex, profileColorName: color };
    const fills = readFills(JSON.parse(readFileSync(join(configDir, 'fills.json'), 'utf8')));
    const instructions = renderPersona(readFileSync(join(configDir, 'AGENTSgen.md'), 'utf8'), fills, {
      profileName: identity.profileName, profileUUID: identity.profileUUID, profileColor: hex, profileColorName: color,
      Color: color, Name: name, color_lowercase: color.toLowerCase(), name_lowercase: name.toLowerCase(), profile_color: color.toLowerCase(),
    });
    // Prepare everything before claiming optid; a typo in a template leaves the project untouched.
    mkdirSync(dir, { mode: 0o700 });
    try {
      saveConfig(dir, { ...defaults, ...identity });
      atomicWrite(join(dir, 'AGENTS.md'), instructions);
      register(registry, identity, folder);
      atomicWrite(registryFile, JSON.stringify(registry, null, 2) + '\n');
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      throw error;
    }
    return dir;
  } finally { await unlock(); }
}
