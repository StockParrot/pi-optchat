// Private, bounded output archives. Archival failure never makes a live process unkillable.
import { createWriteStream, lstatSync, mkdtempSync, openSync, readdirSync, rmSync, type WriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export const ARCHIVE_BYTES = 4 * 1024 * 1024;
export const ARCHIVES_BYTES = 64 * 1024 * 1024;
const MAX_ARCHIVES = 64;
const MAX_QUEUED_BYTES = 512 * 1024;
const PARTIAL_MARKER = Buffer.from('\n[OptChat: archive incomplete; quota, backpressure or write failure. Tool output may contain later bytes.]\n');

/** One extension instance owns its own archive budget and private directory. */
export class OutputArchives {
  private directory?: string;
  private readonly files: OutputArchive[] = [];
  private bytes = 0;
  constructor(readonly fileLimit = ARCHIVE_BYTES, readonly totalLimit = ARCHIVES_BYTES) {}

  /** Reserve disk budget before queueing a write, so parallel jobs cannot exceed it. */
  reserve(bytes: number): boolean {
    if (this.bytes + bytes > this.totalLimit) return false;
    this.bytes += bytes;
    return true;
  }

  /** Keep recent completed logs; never delete a running job's archive to make room. */
  create(failed: (message: string) => void): OutputArchive {
    if (!this.directory) {
      this.cleanOldDirectories();
      this.directory = mkdtempSync(join(tmpdir(), `optchat-exec-${process.pid}-`)); // mode 0700
    }
    // Completed output is recoverable until quota pressure prunes it. Active logs are protected.
    while (this.files.length >= MAX_ARCHIVES || this.totalLimit - this.bytes < this.fileLimit) {
      const index = this.files.findIndex(file => file.completed && file.closed);
      if (index < 0) throw new Error('OptChat output archive budget occupied by live jobs; stop or finish a job first.');
      const [old] = this.files.splice(index, 1);
      rmSync(old.path, { force: true });
      this.bytes -= old.bytes;
    }
    const path = join(this.directory, `${randomUUID()}.log`);
    // wx prevents following an existing path; the private parent prevents replacement by other users.
    const fd = openSync(path, 'wx', 0o600);
    const archive = new OutputArchive(path, createWriteStream(path, { fd, autoClose: true }), this, failed);
    this.files.push(archive);
    return archive;
  }

  private cleanOldDirectories(): void {
    // Only our private, owned directories whose host PID is dead and which are over a day old.
    // A live long-running command must never lose its archive to a later Pi's cleanup.
    for (const name of readdirSync(tmpdir())) {
      const match = /^optchat-exec-(\d+)-[\w-]+$/.exec(name);
      if (!match) continue;
      const path = join(tmpdir(), name);
      try {
        const stat = lstatSync(path);
        if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || Date.now() - stat.mtimeMs < 86_400_000) continue;
        try { process.kill(Number(match[1]), 0); continue; } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') continue;
        }
        rmSync(path, { recursive: true, force: true });
      } catch { /* Another Pi or the OS may already have removed this old directory. */ }
    }
  }
}

/** A capped asynchronous writer: never accumulate an unbounded stream behind a slow disk. */
export class OutputArchive {
  bytes = 0;
  closed = false;
  completed = false;
  private partial = false;
  private ending = false;
  private readonly finished: Promise<void>;
  constructor(readonly path: string, private readonly stream: WriteStream, private readonly owner: OutputArchives,
    private readonly failed: (message: string) => void) {
    this.finished = new Promise(resolve => stream.once('close', () => { this.closed = true; resolve(); }));
    stream.on('error', error => {
      this.partial = true;
      failed(`Output archive incomplete: ${error.message}`);
      // autoClose closes the descriptor even after a write error; the process continues normally.
      stream.destroy();
    });
  }

  /** Preserve an initial prefix; when full, mark it partial and keep capturing bounded tool output. */
  write(chunk: Uint8Array): void {
    if (this.partial || this.ending || this.closed) return;
    const available = Math.max(0, this.owner.fileLimit - this.bytes - PARTIAL_MARKER.length);
    if (this.stream.writableLength + chunk.length > MAX_QUEUED_BYTES || !this.owner.reserve(Math.min(chunk.length, available))) {
      this.markPartial();
      return;
    }
    const kept = chunk.subarray(0, available);
    this.bytes += kept.length;
    if (kept.length) this.stream.write(Buffer.from(kept));
    if (kept.length < chunk.length) this.markPartial();
  }

  private markPartial(): void {
    this.partial = true;
    this.failed('Output archive incomplete: archive quota or disk backpressure; log_path contains only a prefix.');
    if (this.bytes + PARTIAL_MARKER.length <= this.owner.fileLimit && this.owner.reserve(PARTIAL_MARKER.length)) {
      this.bytes += PARTIAL_MARKER.length;
      this.stream.write(PARTIAL_MARKER);
    }
    // No further bytes are queued, but do flush the accepted prefix and its warning.
    void this.close();
  }

  /** Resolve after disk writes finish (or fail), so a final tool result never races its own log. */
  close(): Promise<void> {
    if (!this.ending) { this.ending = true; this.stream.end(); }
    return this.finished;
  }

  /** The process ended; its archive can now be pruned under quota pressure. */
  finish(): Promise<void> {
    this.completed = true;
    return this.close();
  }
}
