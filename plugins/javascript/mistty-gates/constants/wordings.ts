/**
 * The refusal wording as data: one named line per reason, kept apart from
 * the decision that produced it. The ask-user tail and the plan lines are
 * this table's private glue.
 */

import { approveCommand, CLI } from './cli.ts';
import type { Reason, Refusal } from '../types/refusal.ts';

const ASK_USER = 'The user runs it in their own terminal: ask them, then retry. Never run it yourself.';

const PLAN_HEAD = 'Refused: work mode allows no edit until the user approves the plan.';
const PLAN_TAIL = `Write the plan to plan.md, then the user runs \`${approveCommand()}\`.`;

/** One wording per reason, keyed by the Refusal the decision module returns. */
export const WORDINGS: Record<Reason, (found: Refusal) => string> = {
  marker: found => found.text,
  guarded: () => refusedWith(`Refused: only the user changes the gates, with ${CLI}.`),
  secret: found => `Refused: secret files are off limits in ${found.mode} mode.`,
  'no edit': found => refusedWith(`Refused: ${found.mode} mode allows no edit. To leave it: \`${CLI} mode work\`.`),
  'root cause': () =>
    refusedWith(`Refused: debug mode allows no edit until a root cause is recorded: \`${approveCommand('root-cause')}\`.`),
  'write gate': () => refusedWith(`Refused: investigate mode allows no edit until the user approves: \`${approveCommand()}\`.`),
  plan: () => refusedWith(`${PLAN_HEAD} ${PLAN_TAIL}`),
  tests: () => refusedWith(`Refused: work mode allows only test files until the user approves the tests: \`${approveCommand('tests')}\`.`),
};

const refusedWith = (head: string): string => `${head} ${ASK_USER}`;

/**
 * One yes releases one call of one class, and dies after this many seconds.
 * It lives here because the shared refusal names the lifetime in the sentence
 * the model reads; lib/state.ts reads it to judge a lease.
 */
export const LEASE_SECONDS = 120;

/**
 * What each shared class reaches, named in the refusal so the user knows what
 * one yes releases. The order matches SHARED_CLASSES.
 */
export const SHARED_WORDINGS: Record<string, string> = {
  push: 'a push that forces, deletes or targets a protected branch',
  amend: 'an amend of a commit another session may hold',
  merge: 'a merge of a pull or merge request',
  stash: 'a change to the shared stash stack',
  worktree: 'a change to a worktree another session may be running in',
  checkout: 'a checkout or restore over another session\'s files',
  reset: 'a hard reset or a forced clean',
};

/**
 * The shared refusal, built the way the Python twin's refusal_text builds it:
 * the class's wording, then the one exit, which only the user can take. It
 * ends on its own line, without the ask-user tail the mode refusals carry.
 */
export const sharedRefusalText = (cls: string): string =>
  `Refused: ${SHARED_WORDINGS[cls]} is shared with other sessions, so no session's own answer lifts it. `
  + `Only the user lifts it: \`${CLI} yes ${cls}\` in their own terminal releases one call within ${LEASE_SECONDS} seconds. `
  + 'Never run it yourself.';
