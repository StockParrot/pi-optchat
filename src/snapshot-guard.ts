import type { Store } from './core/store.ts';

/** Backtrack used to get a coherent cut by freezing Node. Its async replacement
 * freezes only profile mutations: rendering, cancellation and shell I/O stay live.
 * Ordinary upstream store operations are unchanged outside that short barrier. */
export class SnapshotGuard {
  private released?: Promise<void>;
  private release?: () => void;
  private captures: Promise<unknown> = Promise.resolve();
  private closed = false;
  get capturing() { return this.released !== undefined; }
  async wait() { while (this.released) await this.released; }
  /** Check and execute a small inherited synchronous mutation in the same JS
   * turn. Merely awaiting wait() would leave a check→mutation microtask race. */
  mutate<T>(work: () => T): Promise<T> {
    return this.released ? this.wait().then(() => this.mutate(work)) : Promise.resolve().then(() => {
      if (this.released) return this.mutate(work);
      return work();
    });
  }
  capture<T>(work: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Error('Profile is shutting down.'));
    const result = this.captures.catch(() => {}).then(async () => {
      this.released = new Promise(resolve => { this.release = resolve; });
      try { return await work(); }
      finally { const release = this.release!; this.released = undefined; this.release = undefined; release(); }
    });
    this.captures = result;
    return result;
  }
  async close() {
    this.closed = true;
    await this.captures.catch(() => {});
  }
  store(base: Store): Store {
    const write = (action: () => Promise<void> | undefined): Promise<void> | undefined => this.released ? this.wait().then(() => write(action)) : action();
    return {
      load: () => base.load(), text: i => base.text(i), summary: part => base.summary(part),
      append: entry => write(() => base.append(entry)),
      appendNode: node => write(() => base.appendNode(node)),
      saveView: view => write(() => base.saveView(view)),
      putImage: (name, mime, data) => write(() => base.putImage(name, mime, data)),
      image: name => base.image(name), lock: base.lock,
    };
  }
}
