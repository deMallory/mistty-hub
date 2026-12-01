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
