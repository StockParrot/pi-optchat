import test from 'node:test';
import assert from 'node:assert/strict';
import { MASTER } from '../src/prompts.ts';

test('the main prompt identifies whichever profile is active', () => {
  for (const profile of ['ranger', 'personal']) {
    assert.ok(MASTER(profile).startsWith(`You are OptChat/${profile}, an AI agent`));
  }
  // Selecting another profile changes only the identity, not the shared instructions.
  assert.equal(MASTER('ranger').replace('OptChat/ranger', 'OptChat/personal'), MASTER('personal'));
});
