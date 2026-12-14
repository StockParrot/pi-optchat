// Meaty exchange is a playback choice over a fixed, already-budgeted tree, never a second compaction policy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Memory, bytes, type Entry, type Kind, type Summary } from '../src/core/memory.ts';
import type { Store } from '../src/core/store.ts';
import { cachePayload, splitView } from '../src/core/cache.ts';

/** A complete saved tree lets each test choose the visible frontier without depending on compactor scheduling. */
async function fixture(kinds: Kind[], parts = kinds.map((_, i) => [0, i]), budget = 128000) {
  const entries: Entry[] = kinds.map((kind, i) => ({ i, kind, date: '2026-12-07T12:00:00Z',
    text: `Original ${i}: piada, café e referências.\n\n${'Detalhe que o resumo perdeu. '.repeat(40)}\nFim ${i}.` }));
  const tree: Summary[] = [];
  for (let l = 0; 2 ** l <= kinds.length; l++) for (let i = 0; (i + 1) * 2 ** l <= kinds.length; i++) {
    const text = `summary ${l}:${i}`;
    tree.push({ l, i, text, size: bytes(text) });
  }
  let savedView = JSON.stringify({ parts, merging: false, compaction: { parts, merging: false } });
  const store: Store = {
    load: () => ({ entries, tree, view: savedView }),
    text: i => entries[i].text,
    summary: p => tree.find(n => n.l === p.l && n.i === p.i)!.text,
    append: () => { throw new Error('Playback must not append messages'); },
    appendNode: () => { throw new Error('Playback must not build nodes'); },
    saveView: value => { savedView = value; },
    putImage: () => undefined, image: () => undefined,
  };
  const memory = new Memory({ store, saved: { entries, tree, view: savedView } },
    async () => { throw new Error('Playback must not call a model'); }, () => {}, budget);
  await memory.close();
  return { memory, entries, savedView: () => savedView };
}

test('every visible talk+ → user balloon expands, including multiple talks and multiple balloons; other kinds stay summarized', async () => {
  const { memory, entries } = await fixture(['user', 'tool', 'echo', 'talk', 'talk', 'user', 'tool', 'echo', 'talk', 'user', 'work', 'note', 'talk']);
  const plain = memory.render(), on = memory.render({ meatyExchange: true });
  for (const entry of entries) {
    const selected = [3, 4, 5, 8, 9].includes(entry.i);
    assert.equal(on.includes(entry.text), selected, `${entry.i} ${entry.kind}`);
    assert.equal(on.includes(`summary 0:${entry.i}`), !selected);
  }
  assert.ok(on.includes(`3+1|talk: ${entries[3].text}`), 'paragraphs, Unicode and the complete original survive');
  assert.equal(memory.render({ meatyExchange: false }), plain);
});

test('tool, echo, work and note interrupt adjacency; an unfinished talk balloon does not expand', async () => {
  for (const separator of ['tool', 'echo', 'work', 'note'] as const) {
    const { memory, entries } = await fixture(['talk', separator, 'user', 'talk', 'talk']);
    const on = memory.render({ meatyExchange: true });
    for (const entry of entries) assert.ok(!on.includes(entry.text), `${separator} interrupts the pair`);
  }
});

test('only the first user after a talk balloon expands, not a following consecutive user', async () => {
  const { memory, entries } = await fixture(['talk', 'user', 'user']);
  const on = memory.render({ meatyExchange: true });
  assert.ok(on.includes(entries[0].text) && on.includes(entries[1].text));
  assert.ok(!on.includes(entries[2].text));
});

test('merged entries remain summaries, even when their log contains a talk → user pair', async () => {
  const { memory, entries } = await fixture(['talk', 'user', 'talk', 'user', 'talk', 'user'], [[1, 0], [0, 2], [0, 3], [1, 2]]);
  const on = memory.render({ meatyExchange: true });
  for (const entry of entries) assert.equal(on.includes(entry.text), entry.i === 2 || entry.i === 3);
  assert.ok(on.includes('0+2|summary 1:0') && on.includes('4+2|summary 1:2'));
});

test('a merged user cannot close a visible talk balloon, and a merged talk cannot open one', async () => {
  const { memory } = await fixture(['talk', 'talk', 'user', 'tool', 'talk', 'talk', 'user'], [[0, 0], [0, 1], [1, 1], [1, 2], [0, 6]]);
  assert.equal(memory.render({ meatyExchange: true }), memory.render());
});

test('expansion may exceed the budget but changes neither frontier, measured size, tree, log nor persisted view', async () => {
  const { memory, entries, savedView } = await fixture(['talk', 'talk', 'user', 'tool'], undefined, 256);
  const before = { parts: structuredClone(memory.view), size: memory.size, tree: [...memory.tree], saved: savedView(), plain: memory.render() };
  assert.ok(bytes(memory.render({ meatyExchange: true })) > memory.budget);
  assert.deepEqual(memory.view, before.parts);
  assert.equal(memory.size, before.size);
  assert.deepEqual([...memory.tree], before.tree);
  assert.equal(savedView(), before.saved);
  assert.equal(memory.render(), before.plain);
  assert.deepEqual(memory.entries(), entries);
});

test('multiline originals survive view cache splitting byte-for-byte and leave the current task outside the view', async () => {
  const { memory } = await fixture(['talk', 'talk', 'user']);
  const view = memory.render({ meatyExchange: true });
  assert.equal(splitView(view).join(''), view);
  const payload = { messages: [{ role: 'user', content: [{ type: 'text', text: `${view}\n\nCurrent task` }] }] };
  cachePayload(payload);
  assert.equal(payload.messages[0].content.map(b => b.text).join(''), `${view}\n\nCurrent task`);
  assert.equal(payload.messages[0].content.at(-1)!.text, '\n\nCurrent task');
});

test('system cache marks coexist with multiline Meaty playback without changing text or exceeding four marks', async () => {
  const { memory, entries } = await fixture(Array.from({ length: 120 }, (_, i) => i % 2 ? 'user' : 'talk'));
  const view = memory.render({ meatyExchange: true });
  assert.ok(view.includes(entries.at(-1)!.text), 'the fixture includes complete multiline originals');
  // Exercise both upstream system-cache forms and the compactor's unmarked end.
  // A long view reaches every look-back position, so a fifth mark cannot hide in a short fixture.
  for (const options of [{ system: false }, { system: true }, { system: 'Shared instructions' }, { system: true, end: false }]) {
    type Block = { type: string; text: string; cache_control?: { type: string } };
    const system: Block[] = [{ type: 'text', text: 'Shared instructions\n\nConversation-specific instructions' }];
    const content: Block[] = [{ type: 'text', text: `${view}\n\nCurrent task` }];
    const payload = { system, messages: [{ role: 'user', content }] };
    cachePayload(payload, options);
    assert.equal(system.map(block => block.text).join(''), 'Shared instructions\n\nConversation-specific instructions');
    assert.equal(content.map(block => block.text).join(''), `${view}\n\nCurrent task`);
    assert.equal(content.at(-1)!.text, '\n\nCurrent task');
    assert.equal([...system, ...content].filter(block => block.cache_control).length, 4);
    assert.equal(system.some(block => block.cache_control), !!options.system);
    if (typeof options.system === 'string') assert.equal(system[0].text, options.system);
  }
});

/** Headers are unchanged by expansion, so the cost is exactly the UTF-8 difference of the two bodies. */
function extra(memory: Memory, entry: Entry) {
  return bytes(`${entry.kind}: ${entry.text}`) - bytes(memory.summary({ l: 0, i: entry.i })!.replace(/[\r\n]+/g, ' '));
}

test('Meaty budget spends the original-minus-summary UTF-8 delta, newest message first, including exact fits', async () => {
  const { memory, entries } = await fixture(['talk', 'talk', 'user', 'tool']);
  const userCost = extra(memory, entries[2]), talkCost = extra(memory, entries[1]);
  assert.ok(userCost !== entries[2].text.length, 'multibyte text, kinds and summaries affect the cost');
  const before = memory.render();
  const userOnly = memory.render({ meatyExchange: true, meatyBudget: userCost });
  assert.ok(userOnly.includes(entries[2].text));
  assert.ok(!userOnly.includes(entries[0].text) && !userOnly.includes(entries[1].text));
  assert.equal(bytes(userOnly) - bytes(before), userCost);
  const two = memory.render({ meatyExchange: true, meatyBudget: userCost + talkCost });
  assert.ok(two.includes(entries[1].text) && two.includes(entries[2].text));
  assert.ok(!two.includes(entries[0].text));
  assert.equal(bytes(two) - bytes(before), userCost + talkCost);
  assert.equal(memory.render({ meatyExchange: true, meatyBudget: userCost - 1 }), before, 'one byte short stops before the newest eligible message');
});

test('the first over-budget entry stops the walk: never skip an expensive recent talk to inflate a cheap older one', async () => {
  const { memory, entries } = await fixture(['talk', 'user', 'tool', 'talk', 'talk', 'user']);
  entries[0].text = 'cheap old talk';
  entries[1].text = 'cheap old user';
  entries[3].text = 'cheap earlier talk in same balloon';
  entries[4].text = 'expensive recent talk '.repeat(100);
  const userCost = extra(memory, entries[5]);
  const allowance = userCost + 100;
  const on = memory.render({ meatyExchange: true, meatyBudget: allowance });
  assert.ok(on.includes(entries[5].text));
  for (const i of [0, 1, 3, 4]) assert.ok(!on.includes(entries[i].text), `entry ${i} is not inflated past the stopping point`);
  assert.equal(bytes(on) - bytes(memory.render()), userCost);
});

test('zero allowance permits no positive growth; switching Meaty exchange off ignores the allowance', async () => {
  const { memory } = await fixture(['talk', 'talk', 'user']);
  assert.equal(memory.render({ meatyExchange: true, meatyBudget: 0 }), memory.render());
  assert.equal(memory.render({ meatyExchange: false, meatyBudget: 1000000 }), memory.render());
});

test('the default allowance is 100000 extra bytes, not the size of the entire view or original messages', async () => {
  const { memory, entries } = await fixture(Array.from({ length: 120 }, (_, i) => i % 2 ? 'user' : 'talk'));
  const on = memory.render({ meatyExchange: true });
  const growth = bytes(on) - bytes(memory.render());
  assert.equal(on, memory.render({ meatyExchange: true, meatyBudget: 100000 }));
  assert.ok(growth > 0 && growth <= 100000);
  assert.ok(!on.includes(entries[0].text) && on.includes(entries.at(-1)!.text), 'keep the newest eligible suffix');
  const firstExpanded = entries.findIndex(entry => on.includes(entry.text));
  assert.ok(growth + extra(memory, entries[firstExpanded - 1]) > 100000, 'the next older inflation would exceed the default');
});

test('a no-growth or shrinking replacement uses its actual signed delta, not the entire original length', async () => {
  const { memory, entries } = await fixture(['talk', 'user']);
  entries[1].text = 'hi';
  assert.ok(extra(memory, entries[1]) < 0);
  const on = memory.render({ meatyExchange: true, meatyBudget: 0 });
  assert.ok(on.includes('1+1|user: hi'));
  assert.ok(!on.includes(entries[0].text));
  assert.equal(bytes(on) - bytes(memory.render()), extra(memory, entries[1]));
});

test('single and batched terminal wakes break dialogue without spending budget or hiding older human exchanges', async () => {
  const { memory, entries, savedView } = await fixture(['talk', 'user', 'talk', 'talk', 'user', 'user', 'talk', 'user']);
  const tag = '[unified-exec-completed] [unified-exec] ';
  entries[4].text = tag + '1 background session exited.\n' + 'x'.repeat(5000);
  entries[7].text = tag + '2 background sessions exited.\n' + 'x'.repeat(5000);
  const before = savedView(), plain = memory.render();
  const budget = entries.slice(0, 2).reduce((sum, e) => sum + bytes(e.kind + ': ' + e.text) - bytes('summary 0:' + e.i), 0);
  for (const meatyBudget of [budget, 100000]) {
    const on = memory.render({ meatyExchange: true, meatyBudget });
    for (const e of entries) assert.equal(on.includes('summary 0:' + e.i), e.i >= 2);
    assert.equal(bytes(on) - bytes(plain), budget);
  }
  assert.equal(memory.render(), plain);
  assert.equal(savedView(), before);
  assert.equal(memory.text(4), entries[4].text);
});

test('human discussion of a terminal notification remains eligible', async () => {
  const { memory, entries } = await fixture(['talk', 'user']);
  for (const text of ['[unified-exec-completed] what is this?', 'Explain [unified-exec-completed] [unified-exec] 1 background session exited.']) {
    entries[1].text = text;
    assert.ok(memory.render({ meatyExchange: true }).includes('user: ' + text));
  }
});
