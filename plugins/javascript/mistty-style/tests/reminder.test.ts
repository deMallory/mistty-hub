import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REMINDER } from '../constants/reminder.ts';

test('the reminder carries the voice rules verbatim', () => {
  const lines = REMINDER.split('\n');

  assert.equal('Voice rules for your reply (full text: the mistty-style voice knowledge page).', lines[0]);
  assert.equal('Lead with the result in one line. Then the cause, what changed, and what the person must decide. Stop there.', lines[1]);
  assert.ok(REMINDER.includes('Never narrate your steps ("Let me", "Looking at")'));
  assert.ok(REMINDER.endsWith('The person decides; you analyse and show.'));
});
