// Three logical full save points, sharing immutable compressed blocks.
import { captureBlocks, manifest, seal, unpack, validId, type Manifest } from './backtrack-blocks.ts';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { record } from './core/cache.ts';
import { atomicWrite } from './store.ts';

const HISTORY = '.backtrack';
// Keep repository history, live socket ownership and actual billing/rate-limit
// telemetry outside the rewind. Everything else, including imports and runs, goes in.
const retained = new Set([HISTORY, '.git', 'usage.jsonl', 'limits.json']);
interface Snapshot {
  version: 1;
  input: string;
  childrenActive: boolean;
  directories: string[];
  files: { path: string; data: string }[];
}
type Point = string | Manifest; // Existing v1 gzip IDs age out naturally.
export interface BacktrackPlan { snapshot: Snapshot; keep: Point[] }
const history = (dir: string) => join(dir, HISTORY);
const point = (v: unknown): v is Point => validId(v) || manifest(v);
function stack(dir: string): Point[] {
  const file = join(history(dir), 'index.json');
  if (!existsSync(file)) return [];
  const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(saved) || saved.length > 3 || !saved.every(point) || new Set(saved.map(p => typeof p === 'string' ? p : p.id)).size !== saved.length) throw new Error('Invalid backtrack index.');
  return saved;
}
// Archives are local persisted data, still checked before any destructive work:
// a damaged path must never escape the profile or replace a protected file.
function safePath(path: unknown): path is string {
  return typeof path === 'string' && !/[\\\0:]/.test(path)
    && path.split('/').every(part => !!part && part !== '.' && part !== '..') && !retained.has(path.split('/')[0]);
}
/** Avoid a repeated-group regexp: V8 can exhaust its regexp stack on a perfectly
 * valid multi-megabyte file. A negative character scan is linear and bounded. */
function validBase64(value: unknown): value is string {
  if (typeof value !== 'string' || value.length % 4 !== 0) return false;
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  return !/[^A-Za-z0-9+/]/.test(value.slice(0, value.length - padding));
}
function readSnapshot(value: unknown): Snapshot {
  if (!record(value) || value.version !== 1 || typeof value.input !== 'string' || typeof value.childrenActive !== 'boolean'
    || !Array.isArray(value.directories) || !value.directories.every(safePath) || !Array.isArray(value.files)
    || !value.files.every(f => record(f) && safePath(f.path) && validBase64(f.data)))
    throw new Error('Invalid backtrack snapshot.');
  const snapshot = value as unknown as Snapshot;
  const paths = [...snapshot.directories, ...snapshot.files.map(f => f.path)], files = new Set(snapshot.files.map(f => f.path));
  if (new Set(paths).size !== paths.length || paths.some(path => {
    const parts = path.split('/'); parts.pop();
    while (parts.length) { if (files.has(parts.join('/'))) return true; parts.pop(); }
    return false;
  })) throw new Error('Conflicting paths in backtrack snapshot.');
  return snapshot;
}
/** Enumerate ordinary files only; sockets stay live and symlinks are refused rather than followed. */
function entries(dir: string) {
  const directories: string[] = [], files: string[] = [];
  const walk = (relative: string) => {
    for (const entry of readdirSync(join(dir, relative), { withFileTypes: true })) {
      if ((!relative && retained.has(entry.name)) || entry.isSocket()) continue;
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { directories.push(path); walk(path); }
      else if (entry.isFile()) files.push(path);
      else throw new Error(`Backtrack refuses a symlink or special file: ${path}`);
    }
  };
  walk(''); return { directories, files };
}
function saveStack(dir: string, keep: Point[]) {
  atomicWrite(join(history(dir), 'index.json'), JSON.stringify(keep));
  // Publish the new index first: a crash can leave an orphan, never a dangling pointer.
  const live = new Set<string>();
  for (const p of keep) if (typeof p !== 'string') for (const file of p.files) for (const block of file.blocks) live.add(block.pack);
  for (const name of readdirSync(history(dir))) {
    const obsolete = name.endsWith('.pack') && validId(name.slice(0, -5)) && !live.has(name.slice(0, -5));
    const legacy = name.endsWith('.json.gz') && validId(name.slice(0, -8)) && !keep.includes(name.slice(0, -8));
    if (obsolete || legacy) rmSync(join(history(dir), name));
  }
}
/** Synchronous implementation for offline callers and the persistence worker.
 * The live harness must use snapshotBacktrackAsync under its SnapshotGuard. */
export function snapshotBacktrack(dir: string, input: string, childrenActive = false) {
  if (existsSync(join(history(dir), 'restore.gz'))) throw new Error('A backtrack restore is pending; restart Pi to finish it.');
  const previous = stack(dir), contents = entries(dir), id = randomUUID();
  mkdirSync(history(dir), { recursive: true, mode: 0o700 });
  const last = previous.at(-1);
  const blocks = captureBlocks(dir, history(dir), contents.files, typeof last === 'string' ? undefined : last);
  saveStack(dir, [...previous.slice(-2), seal({ version: 2, id, input, childrenActive, directories: contents.directories, ...blocks })]);
}
/** Read and validate the chosen state before closing any live resources. */
export function prepareBacktrack(dir: string, turns = 1): BacktrackPlan {
  if (!Number.isInteger(turns) || turns < 1 || turns > 3) throw new Error('Use /backtrack [1|2|3].');
  const saved = stack(dir), at = saved.length - turns;
  if (at < 0) throw new Error(`Only ${saved.length} backtrack snapshot(s) available. Snapshots start with messages sent after this feature was installed.`);
  const p = saved[at];
  const snapshot = readSnapshot(typeof p === 'string'
    ? JSON.parse(gunzipSync(readFileSync(join(history(dir), `${p}.json.gz`))).toString('utf8'))
    : { version: 1, input: p.input, childrenActive: p.childrenActive, directories: p.directories, files: p.files.map(file => unpack(history(dir), file)) });
  if (snapshot.childrenActive) throw new Error('That save point had active subagents. Choose a save point without active subagents.');
  return { snapshot, keep: saved.slice(0, at) };
}
/** Caller holds the profile lock and has closed all writers. A journal makes interrupted restores replayable. */
export function restoreBacktrack(dir: string, plan: BacktrackPlan) {
  entries(dir); // Refuse unexpected symlinks before publishing a restore intent.
  atomicWrite(join(history(dir), 'restore.gz'), gzipSync(JSON.stringify(plan)));
  recoverBacktrack(dir);
}
/** Finish an interrupted restore under the profile lock, before loading memory, inbox or child runs. */
export function recoverBacktrack(dir: string) {
  const journal = join(history(dir), 'restore.gz');
  if (!existsSync(journal)) return;
  const saved: unknown = JSON.parse(gunzipSync(readFileSync(journal)).toString('utf8'));
  if (!record(saved) || !Array.isArray(saved.keep) || saved.keep.length > 3 || !saved.keep.every(point)) throw new Error('Invalid backtrack restore journal.');
  const snapshot = readSnapshot(saved.snapshot);
  entries(dir);
  // The profile directory itself stays put: its lock and window sockets must not
  // disappear, even briefly, while the old owner is finishing the restore.
  for (const entry of readdirSync(dir, { withFileTypes: true })) if (!retained.has(entry.name) && !entry.isSocket())
    rmSync(join(dir, entry.name), { recursive: true, force: true });
  for (const path of snapshot.directories) mkdirSync(join(dir, path), { recursive: true, mode: 0o700 });
  for (const { path, data } of snapshot.files) atomicWrite(join(dir, path), Buffer.from(data, 'base64'));
  saveStack(dir, saved.keep);
  rmSync(journal);
}
