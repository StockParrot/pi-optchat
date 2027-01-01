// A checkpoint owns a manifest, not a chain of deltas. Any of the last three
// manifests can be restored without replaying earlier turns or trusting live files.
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fstatSync, fsyncSync, lstatSync, openSync, readSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { record } from './core/cache.ts';
import { syncDirectory } from './store.ts';

const BLOCK = 256 * 1024;
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
interface Block { pack: string; offset: number; length: number; hash: string }
interface File { path: string; stamp: string; blocks: Block[] }
export interface Manifest { checksum: string; packs: Record<string, string>; version: 2; id: string; input: string; childrenActive: boolean; directories: string[]; files: File[] }
export const seal = (data: Omit<Manifest, 'checksum'>): Manifest => ({ ...data, checksum: hash(Buffer.from(JSON.stringify(data))) });
function intact({ checksum, ...data }: Record<string, unknown>) {
  return checksum === hash(Buffer.from(JSON.stringify(data)));
}
export const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);
const number = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
export function manifest(v: unknown): v is Manifest {
  return record(v) && v.version === 2 && intact(v) && record(v.packs) && validId(v.id) && typeof v.input === 'string' && typeof v.childrenActive === 'boolean'
    && Array.isArray(v.directories) && v.directories.every(d => typeof d === 'string') && Array.isArray(v.files)
    && v.files.every(f => record(f) && typeof f.path === 'string' && typeof f.stamp === 'string' && Array.isArray(f.blocks)
      && f.blocks.every(b => record(b) && validId(b.pack) && number(b.offset) && number(b.length) && b.length <= BLOCK + 1024
        && typeof b.hash === 'string' && /^[a-f0-9]{64}$/.test(b.hash)));
}
function read(fd: number, buffer: Buffer, offset: number) {
  for (let done = 0; done < buffer.length;) {
    const n = readSync(fd, buffer, done, buffer.length - done, offset + done);
    if (!n) throw new Error('Short read in backtrack.');
    done += n;
  }
  return buffer;
}
// Cache only stable file identities. A changed log is rehashed in bounded chunks:
// even an in-place rewrite of its prefix must not be mistaken for an append.
function stamp(file: string) {
  const s = lstatSync(file, { bigint: true });
  if (!s.isFile()) throw new Error('Unexpected backtrack file type.');
  return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
}
export function captureBlocks(dir: string, history: string, paths: string[], previous?: Manifest) {
  // A Dropbox resync or a damaged/missing pack must not propagate stale
  // references into a fresh checkpoint. Rebuild from live files on mismatch.
  if (previous) {
    const packs = previous.packs;
    const checked = new Set<string>();
    for (const file of previous.files) for (const { pack } of file.blocks) {
      if (checked.has(pack)) continue;
      checked.add(pack);
      try {
        if (packs[pack] !== stamp(join(history, `${pack}.pack`))) previous = undefined;
      } catch { previous = undefined; }
    }
  }
  const known = new Map<string, Block>(), files = new Map<string, File>();
  for (const file of previous?.files ?? []) {
    files.set(file.path, file);
    for (const block of file.blocks) known.set(block.hash, block);
  }
  // Pack new blocks together: one sequential write and one flush, not a disk
  // barrier per file or per block. Cap each pack so a lone surviving block
  // cannot pin a whole obsolete profile. Only publish the index afterwards.
  let out: number | undefined, pack = '', offset = 0;
  const finish = () => {
    if (out === undefined) return;
    const fd = out; out = undefined;
    try { fsyncSync(fd); } finally { closeSync(fd); }
  };
  const buffer = Buffer.allocUnsafe(BLOCK);
  try {
    const result = paths.map(path => {
      const source = join(dir, path), before = stamp(source), old = files.get(path);
      if (old?.stamp === before) return old;
      const fd = openSync(source, 'r'), blocks: Block[] = [];
      try {
        const size = fstatSync(fd).size;
        for (let at = 0; at < size; at += BLOCK) {
          const bytes = read(fd, buffer.subarray(0, Math.min(BLOCK, size - at)), at);
          const digest = hash(bytes), existing = known.get(digest);
          if (existing) { blocks.push(existing); continue; }
          const data = gzipSync(bytes, { level: 1 });
          if (out === undefined || offset >= 4 * 1024 * 1024) {
            finish(); pack = randomUUID(); offset = 0;
            out = openSync(join(history, `${pack}.pack`), 'wx', 0o600);
          }
          writeFileSync(out, data);
          const block = { pack, offset, length: data.length, hash: digest };
          blocks.push(block); known.set(digest, block); offset += data.length;
        }
      } finally { closeSync(fd); }
      if (stamp(source) !== before) throw new Error(`Changed during backtrack: ${path}`);
      return { path, stamp: before, blocks };
    });
    finish();
    if (pack) syncDirectory(history);
    const packs: Record<string, string> = {};
    for (const file of result) for (const block of file.blocks)
      packs[block.pack] ??= stamp(join(history, `${block.pack}.pack`));
    return { files: result, packs };
  } finally { if (out !== undefined) closeSync(out); }
}
export function unpack(history: string, file: File) {
  const bytes = file.blocks.map(block => {
    const path = join(history, `${block.pack}.pack`);
    if (!lstatSync(path).isFile()) throw new Error('Invalid backtrack pack.');
    const fd = openSync(path, 'r');
    try {
      const data = gunzipSync(read(fd, Buffer.allocUnsafe(block.length), block.offset), { maxOutputLength: BLOCK });
      if (hash(data) !== block.hash) throw new Error('Corrupt backtrack block.');
      return data;
    } finally { closeSync(fd); }
  });
  return { path: file.path, data: Buffer.concat(bytes).toString('base64') };
}
