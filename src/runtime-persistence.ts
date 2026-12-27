/** Async entry points for our local features only. Inherited OptChat persistence
 * stays unchanged for upstream parity; the worker reuses the same crash-safe
 * backtrack algorithms without running their disk/compression work on Pi's loop. */
import { persistence } from './persistence.ts';
import { dataHome, type ProfileConfig, type ConfigPatch } from './profiles.ts';
/** The full validated archive stays on the worker, not copied across the UI
 * thread just so the command can read the discarded input. */
export interface PreparedBacktrack { token: string; snapshot: { input: string; childrenActive: boolean } }

const configs = new WeakMap<ProfileConfig, Promise<void>>();
/** Settings is an explicit responsiveness exception to upstream parity. Merge
 * each patch on the worker at execution time, retaining earlier successful saves. */
export function applyConfigAsync(dir: string, config: ProfileConfig, patch: ConfigPatch | Partial<ProfileConfig>) {
  const captured = structuredClone(patch);
  const saved = (configs.get(config) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const next = await persistence<ProfileConfig>('profiles', 'saveConfigPatch', dir, config, captured);
    if (captured.computer === null) delete config.computer;
    if (captured.computerPermissionMode === null) delete config.computerPermissionMode;
    Object.assign(config, next);
  });
  configs.set(config, saved);
  void saved.catch(() => {});
  return saved;
}
export async function flushConfig(config: ProfileConfig) {
  while (configs.has(config)) {
    const last = configs.get(config)!;
    await last.catch(() => {}); // Each caller owns and reports its original error.
    if (configs.get(config) === last) { configs.delete(config); break; }
  }
}
export const patchConfigAsync = (dir: string, patch: ConfigPatch) => persistence<ProfileConfig>('profiles', 'patchConfigFile', dir, patch);

export const completeConfigAsync = (dir: string) => persistence<ProfileConfig>('profiles', 'completeConfig', dir);
export const ensureLocalProfileAsync = (cwd: string, home = dataHome()) => persistence<string>('local-profile', 'ensureLocalProfile', cwd, home);
export const recoverBacktrackAsync = (dir: string) => persistence('backtrack', 'recoverBacktrack', dir);
export const snapshotBacktrackAsync = (dir: string, input: string, children = false) => persistence('backtrack', 'snapshotBacktrack', dir, input, children);
export const prepareBacktrackAsync = (dir: string, turns: number) => persistence<PreparedBacktrack>('backtrack', 'prepareBacktrack', dir, turns);
export const restoreBacktrackAsync = (dir: string, plan: PreparedBacktrack) => persistence('backtrack', 'restoreBacktrack', dir, { token: plan.token });
