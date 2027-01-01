// A real Node worker, not a promise around blocking work. Only our local feature
// jobs live here, including durability barriers for the live file store.
import { parentPort } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';

// Node's default TS loader refuses files under node_modules. A narrowly scoped
// source hook transforms only this package's worker-side algorithms, including
// when installed/relocated. Both transformation and reads happen on this worker,
// never the UI thread; no runtime compiler dependency or generated patch needed.
const sourceRoot = new URL('./', import.meta.url).href;
registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith(sourceRoot) && url.endsWith('.ts')) {
      const source = stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform', sourceUrl: url });
      return { format: 'module', source, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
// Abandoned commands cannot retain an unbounded collection of full profiles.
const plans = new Map();
const allowed = {
  store: ['atomicWrite', 'appendChecked', 'appendJson', 'appendBatch'],
  backtrack: ['snapshotBacktrack', 'prepareBacktrack', 'restoreBacktrack', 'recoverBacktrack'],
  profiles: ['completeConfig', 'patchConfigFile', 'saveConfigPatch'],
  'local-profile': ['ensureLocalProfile'],
};
let tail = Promise.resolve();
parentPort.on('message', ({ id, operation, args, environment }) => {
  tail = tail.then(async () => {
    try {
      for (const [key, value] of Object.entries(environment ?? {})) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      let value;
      if (operation !== 'barrier') {
        const [method, ...parameters] = args;
        if (!allowed[operation]?.includes(method)) throw new Error('Unsupported local persistence operation');
        const module = await import(`./${operation}.ts`);
        if (operation === 'backtrack' && method === 'prepareBacktrack') {
          const plan = module.prepareBacktrack(...parameters), token = randomUUID();
          while (plans.size >= 2) plans.delete(plans.keys().next().value);
          plans.set(token, { dir: parameters[0], plan });
          value = { token, snapshot: { input: plan.snapshot.input, childrenActive: plan.snapshot.childrenActive } };
        } else if (operation === 'backtrack' && method === 'restoreBacktrack') {
          const [dir, handle] = parameters, saved = plans.get(handle?.token);
          if (!saved || saved.dir !== dir) throw new Error('Prepared backtrack expired; prepare it again.');
          try { module.restoreBacktrack(dir, saved.plan); }
          finally { plans.delete(handle.token); }
        } else value = await module[method](...parameters);
      }
      parentPort.postMessage({ id, value });
    } catch (error) {
      parentPort.postMessage({ id, error: { message: error.message, code: error.code, stack: error.stack } });
    }
  });
});
