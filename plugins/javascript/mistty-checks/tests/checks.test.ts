/**
 * Rows for lib/checks.ts, ported from the Python twin's Patterns and
 * Record test classes: the pattern decisions and the record's refusal logic.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  announcesAction,
  claimsTestsPass,
  freshRecord,
  isTestCommand,
  needsTests,
  recordTool,
  refusal,
  sentBack,
  type TurnRecord,
} from '../lib/checks.ts';

/** Records a bash tool call the way the hook does. */
const bash = (record: TurnRecord, command: string, returncode = 0): void => {
  recordTool(record, 'bash', { command }, { returncode });
};

test('test commands are recognised inside wrappers and chains', () => {
  for (const command of [
    'pytest tests/core',
    'uv run --no-sync pytest tests/core/test_loop.py',
    'cd harness/core && cargo test checks',
    'cargo nextest run',
    'npm run test',
    'pnpm test \u002d\u002d \u002d\u002dwatch=false',
    'python -m unittest discover',
    './vendor/bin/phpunit',
    'go test ./...',
  ]) {
    assert.ok(isTestCommand(command), command);
  }

  for (const command of [ 'cargo build', 'cat pytest.ini', 'ls tests', 'git commit -m \'make tests pass\'', 'npm install' ]) {
    assert.ok(!isTestCommand(command), command);
  }
});

test('claims are recognised and plain mentions are not', () => {
  for (const text of [
    'Fixed. Tests pass.',
    'All tests passed.',
    'The tests are all passing now.',
    'All green.',
    'Corrigé, les tests passent.',
  ]) {
    assert.ok(claimsTestsPass(text), text);
  }

  for (const text of [ 'Untested: the empty input case.', 'The tests don\'t pass yet.', 'I added two tests.' ]) {
    assert.ok(!claimsTestsPass(text), text);
  }
});

test('a quoted or negated phrase is not a claim', () => {
  for (const text of [
    'Saying "Tests pass" would be a claim I cannot back.',
    'I won\'t write `tests pass` until they run.',
    'I did not say the tests pass.',
    'I never claimed all tests passed.',
    'I haven\'t seen the tests pass yet.',
  ]) {
    assert.ok(!claimsTestsPass(text), text);
  }
});

test('a bare claim is still caught', () => {
  assert.ok(claimsTestsPass('Tests pass.'));
  assert.ok(claimsTestsPass('No regressions, tests pass.'));
  assert.ok(claimsTestsPass('I could not reach the API. Tests pass.'));
  assert.ok(claimsTestsPass('I fixed the "parser". Tests pass.'));
});

test('announcements are recognised and outcome reports are not', () => {
  for (const text of [
    'Je lance maintenant les suites de tests.',
    'Je relance la migration.',
    'Je vais lancer la suite complète.',
    'Je suis en train de vérifier la configuration.',
    'I am running the test suite now.',
    'I\'m about to check the logs.',
    'Let me run the linter.',
    'I will fix the failing test.',
    'Lancement de la build.',
    'Now the wiki page.',
    'Next, the tests.',
    'The parser is fixed.\n\nNow the wiki page.\n',
  ]) {
    assert.ok(announcesAction(text), text);
  }

  for (const text of [
    'Tests passed: 42/42.',
    'Done. All tests pass.',
    'J\'ai lancé les tests, ils passent tous.',
    'I ran the tests and they pass.',
    'I checked the config; it is fine.',
    'I\'m going to explain the results below.',
    'Let me know if you want me to run the full suite.',
    'The tests need a database, so I could not run them.',
    'Now that the tests pass, here is the summary.',
    'Tests now pass.',
    'The next steps are below.',
    'Now the build passes.\n\nAll 42 tests are green.',
  ]) {
    assert.ok(!announcesAction(text), text);
  }
});

test('html edits under docs need no tests but templates do', () => {
  assert.ok(!needsTests('/home/user/project/docs/Checking the analysis.html'));
  assert.ok(!needsTests('docs/report.html'));
  assert.ok(!needsTests('docs\\course\\index.html'));
  assert.ok(needsTests('src/templates/index.html'));
  assert.ok(needsTests('docs-page.html'));
});

test('a claim without a test run is refused', () => {
  const reason = refusal(freshRecord(), 'Done. Tests pass.');

  assert.match(reason ?? '', /no test command ran in this turn/);
});

test('a claim after a test run is accepted', () => {
  const record = freshRecord();

  bash(record, 'uv run pytest tests/core');
  assert.equal(null, refusal(record, 'Done. Tests pass.'));
});

test('a claim after a failing test run is refused', () => {
  const record = freshRecord();

  bash(record, 'uv run pytest tests/core', 1);
  assert.match(refusal(record, 'Tests pass.') ?? '', /last test command in this turn failed/);
  bash(record, 'uv run pytest tests/core');
  assert.equal(null, refusal(record, 'Tests pass.'));
});

test('an announced action without a result is refused', () => {
  assert.match(refusal(freshRecord(), 'Je lance maintenant les suites de tests.') ?? '', /announces an action/);
});

test('an announced action is refused even after tool calls', () => {
  const record = freshRecord();

  bash(record, 'uv run pytest tests/core');
  assert.match(refusal(record, 'Je lance maintenant les suites de tests.') ?? '', /announces an action/);
});

test('an outcome report after a test run is accepted', () => {
  const record = freshRecord();

  bash(record, 'uv run pytest tests/core');
  assert.equal(null, refusal(record, 'Tests passed: 42/42.'));
});

test('edits after the last test run are refused once', () => {
  const record = freshRecord();

  bash(record, 'cargo test');
  recordTool(record, 'edit', { file_path: 'src/lib.rs' }, null);

  const reason = refusal(record, 'Done.');

  sentBack(record);
  assert.match(reason ?? '', /src\/lib\.rs/);
  assert.equal(null, refusal(record, 'The tests need a database, so I could not run them.'));
  assert.equal(1, record.retries);
});

test('a test run clears earlier edits and prose edits need none', () => {
  const record = freshRecord();

  recordTool(record, 'write_file', { file_path: 'src/main.py' }, null);
  recordTool(record, 'start', { command: 'pytest' }, null);
  recordTool(record, 'write_file', { file_path: 'docs/notes.md' }, null);
  assert.deepEqual([], record.untested_edits);
  assert.equal(null, refusal(record, 'Done.'));
});
