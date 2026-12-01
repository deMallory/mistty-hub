/**
 * The turn checks' detection data: the test-command pattern, the claim and
 * announcement wordings, and the prose-file set. The decisions in lib/checks.ts
 * read these as data and add no wording of their own.
 */

/** A test command, recognized inside wrappers and chains. */
export const TEST_COMMAND = new RegExp(
  `(?:^|[\\s;&|(/])(?:${[
    'pytest',
    'py\\.test',
    'tox',
    'nox',
    'python3?\\s+-m\\s+(?:pytest|unittest)',
    'cargo\\s+(?:test|nextest)',
    'go\\s+test',
    '(?:npm|pnpm|yarn|bun)\\s+(?:run\\s+)?test',
    'jest',
    'vitest',
    'mocha',
    'playwright\\s+test',
    '(?:make|just)\\s+test',
    'mvn\\s+(?:test|verify)',
    'gradlew?\\s+test',
    'phpunit',
    'rspec',
    'dotnet\\s+test',
    'swift\\s+test',
    'mix\\s+test',
    'ctest',
  ].join('|')})(?:$|[\\s;&|)])`,
);

/** The phrase "the tests pass", in the shapes a final answer uses. */
export const TESTS_PASS_CLAIM = new RegExp(
  [
    '\\btests?\\s+(?:now\\s+|all\\s+|still\\s+)?(?:pass|passes|passed|succeed|succeeds|succeeded)\\b',
    '\\btests?\\s+(?:are|were)\\s+(?:all\\s+|now\\s+)?(?:passing|green)\\b',
    '\\ball\\s+green\\b',
    '\\btests?\\s+passent\\b',
  ].join('|'),
  'gi',
);

/** Present or future intent, in English and French. Outcome reports ("I ran the tests") and offers ("Let me know if...") do not match. */
export const ACTION_ANNOUNCEMENT = new RegExp(
  [
    '\\bje\\s+(?:lance|relance|démarre|exécute|vérifie|check(?:e|er)?|suis\\s+en\\s+train\\s+de)\\b',
    '\\bje\\s+vais\\s+(?:lancer|vérifier|checker|exécuter|tester)\\b',
    '\\bi(?:\'m|\\s+am)\\s+(?:running|launching|starting|checking)\\b',
    '\\blet\\s+me\\s+(?:run|check|launch|start|look|grep|search|test)\\b',
    '\\bi\\s+will\\s+(?:run|launch|check|start|test|fix|edit)\\b',
    '\\bi(?:\'m|\\s+am)\\s+about\\s+to\\s+(?:run|launch|check|start|test)\\b',
    '\\bi(?:\'m|\\s+am)\\s+going\\s+to\\s+(?:run|launch|check|start|test)\\b',
    '\\blancement\\s+de\\b',
  ].join('|'),
  'i',
);

/** A progress note opening the last line ("Now the wiki page."). Read on the last line only: "now the build passes" inside a report is an outcome. */
export const TRAILING_PROGRESS_NOTE = /^\s*now,?\s+(?:the|to|for|on|onto|let\s+me|i'll)\b|^\s*next,?\s+(?:the|let\s+me|i'll|up)\b/i;

/** Prose and pages under a docs folder need no test run; templates do. */
export const PROSE_EXTENSIONS = new Set([ 'md', 'mdx', 'markdown', 'txt', 'rst', 'adoc' ]);

/** A negation earlier in the same sentence turns the phrase into a denial. */
export const NEGATION = /\b(?:not|never|didn't|wasn't|haven't|can't|cannot)\b/i;
/** The sentence-end marks, walked to find the sentence a phrase sits in. */
export const SENTENCE_END = /[.!?\n]/g;
