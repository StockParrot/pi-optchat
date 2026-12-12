// Declarative persona fills: repeatability within a draw, nesting, conditionals and useful validation failures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFills, renderPersona } from '../src/persona.ts';

test('a generator draws once per persona; repeated and nested references reuse the same choice', () => {
  const fills = readFills({ shoes: ['boots', 'sneakers'], outfit: ['{{shoes}} with {{Color}} socks'] });
  for (let i = 0; i < 30; i++) {
    const text = renderPersona('{{shoes}}|{{outfit}}|{{shoes}}', fills, { Color: 'Blue' });
    const [shoes, outfit, repeat] = text.split('|');
    assert.equal(shoes, repeat);
    assert.equal(outfit, `${shoes} with Blue socks`);
  }
});

test('conditional fills share the same selector even when the selector is mentioned later', () => {
  const fills = readFills({ gender: ['woman', 'man'], detail: { by: 'gender', choices: { woman: ['makeup'], man: ['beard'] } } });
  for (let i = 0; i < 30; i++) {
    const [detail, gender] = renderPersona('{{detail}}|{{gender}}', fills, {}).split('|');
    assert.equal(detail, gender === 'woman' ? 'makeup' : 'beard');
  }
});

test('invalid fill files, unknown references, cycles and missing conditional branches fail clearly', () => {
  for (const value of [[], null, { shoes: [] }, { shoes: [12] }, { 'bad-key': ['x'] }, { detail: { by: 'gender', choices: { man: [] } } }])
    assert.throws(() => readFills(value), /fills.json|fill/i);
  assert.throws(() => renderPersona('{{shoes}}', {}, {}), /Unknown persona fill: shoes/);
  assert.throws(() => renderPersona('{{toString}}', {}, {}), /Unknown persona fill/);
  assert.throws(() => renderPersona('{{a}}', readFills({ a: ['{{b}}'], b: ['{{a}}'] }), {}), /Circular persona fill/);
  assert.throws(() => renderPersona('{{a}}', readFills({ a: { by: 'a', choices: { x: ['y'] } } }), {}), /Circular persona fill/);
  assert.throws(() => renderPersona('{{a}}', readFills({ a: { by: 'gender', choices: { man: ['x'] } } }), { gender: 'woman' }), /no choices/);
  assert.throws(() => renderPersona('{{bad-key}}', {}, {}), /Malformed persona placeholder/);
  assert.throws(() => renderPersona('{{Color}}', readFills({ Color: ['Red'] }), { Color: 'Blue' }), /reserved/);
});
