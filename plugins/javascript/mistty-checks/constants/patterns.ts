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

/** A ratio ("42/42") an answer cites. A plain integer is too common in prose to read as a claim. */
export const RATIO = /(?<![\w/])(\d+\/\d+)(?![\w/])/g;

/** A thousands count ("1,405") an answer cites. */
export const THOUSANDS = /\b(\d{1,3}(?:,\d{3})+)\b/g;

/**
 * A commit sha: 7 to 40 hex digits with at least one digit and one letter, so a
 * bare number and a word are both left alone. The lookarounds, not word
 * boundaries, so a longer hex run is not read as its own 40-digit window.
 */
export const SHA_TOKEN = /(?<![0-9a-f])(?=[0-9a-f]*[0-9])(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}(?![0-9a-f])/gi;

/** The one line a fix records its mutation check on. */
export const MUTATION_LINE = /^[ \t]*mutation:[ \t]*(.+)$/gim;
/** The five keys that line must carry. */
export const MUTATION_KEY = /\b(broke|red|revert|green|diff)=/gi;

/**
 * A cause an answer gives for how the code behaved. The cause marker alone is
 * too common ("I could not run them because the database is down"), so the same
 * sentence must also name a behaviour, in BEHAVIOUR.
 */
export const CAUSAL_CLAIM = new RegExp(
  [
    '\\b(?:because',
    'caused\\s+by',
    'due\\s+to',
    'led\\s+to',
    'results?\\s+from',
    'the\\s+reason\\s+(?:is|was)',
    'which\\s+is\\s+why',
  ].join('|') + ')\\b',
  'i',
);

/** The behaviours a flagged cause must be about. */
export const BEHAVIOUR = new RegExp(
  [
    '\\b(?:fail\\w*',
    'pass\\w*',
    'error\\w*',
    'crash\\w*',
    'break\\w*',
    'broke',
    'work\\w*',
    'regression\\w*',
    'bug\\w*',
    'race\\w*',
    'leak\\w*',
    'timeout\\w*',
    'hangs?',
    'hanging',
    'slow\\w*',
    'dropped',
    'drops',
    'truncat\\w*',
  ].join('|') + ')\\b',
  'i',
);

/** A cause the sentence itself denies ("not because") is no cause to flag. */
export const DENIED_CAUSE = /\b(?:not|never|cannot|can't|no\s+evidence)\b/i;

/** A claim that a fix is verified. A plain "fixed" is not one: the verdict has to say it was checked. */
export const FIX_CLAIM = new RegExp(
  [
    '\\b(?:fix|bug|regression|patch|defect)\\b[^.!?\\n]{0,80}?(?:verified|proven|confirmed|proves?)\\b',
    '\\b(?:verified|confirmed|proven|proves?)\\b[^.!?\\n]{0,40}?\\b(?:fix|bug|regression|patch)\\b',
    '\\bfix(?:ed)?\\s+and\\s+(?:verified|proven|confirmed)\\b',
    '\\bfix\\s+(?:works|holds)\\b',
  ].join('|'),
  'i',
);

/** The sentence marks a flagged cause is cut at. */
export const SENTENCE = /(?<=[.!?])\s+|\n+/;
