import { Worker } from 'node:worker_threads';

/** Our local profile/backtrack filesystem jobs share one worker.
 * Calls are acknowledged only after the original durable algorithm finishes.
 * Idle workers do not keep headless Pi alive; outstanding requests always do. */
let worker: Worker | undefined;
let sequence = 0;
const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
function start() {
  if (worker) return worker;
  // The portable runtime is Node 22.23+. Native transformation lets the worker
  // reuse our audited TypeScript algorithms without a second build or Jiti cache.
  // Both src/*.ts and compiled dist/*.js resolve the packaged source worker.
  const current = new Worker(new URL('../src/persistence-worker.mjs', import.meta.url), {
    execArgv: ['--experimental-transform-types', '--disable-warning=ExperimentalWarning'],
  });
  worker = current;
  const fail = (error: Error) => {
    if (worker !== current) return;
    worker = undefined;
    for (const request of pending.values()) request.reject(error);
    pending.clear();
    void current.terminate();
  };
  current.on('error', fail);
  current.on('exit', code => fail(new Error(`Persistence worker exited (${code}); pending writes were not acknowledged.`)));
  current.on('message', ({ id, value, error }) => {
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    if (error) request.reject(Object.assign(new Error(error.message), { code: error.code, stack: error.stack }));
    else request.resolve(value);
    if (!pending.size) current.unref();
  });
  current.unref();
  return current;
}
export function persistence<T = void>(operation: string, ...args: unknown[]): Promise<T> {
  const current = start(), id = ++sequence;
  current.ref();
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    const environment = Object.fromEntries(['OPTCHAT_HOME', 'HOME', 'USERPROFILE', 'TMPDIR', 'TEMP', 'TMP', 'PI_CODING_AGENT_DIR'].map(key => [key, process.env[key]]));
    try { current.postMessage({ id, operation, args, environment }); }
    catch (error) { pending.delete(id); if (!pending.size) current.unref(); reject(error); }
  });
}
export const persistenceBarrier = () => persistence('barrier');
