/**
 * Rows for lib/checks.ts, ported from the Python twin's Patterns and
 * Record test classes: the pattern decisions and the record's refusal logic.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  announcesAction,
  claimsTestsPass,
  dumpRecord,
  freshRecord,
  isTestCommand,
  loadRecord,
  needsTests,
  nowMs,
  refusal,
  recordTool,
  sentBack,
  type TurnRecord,
} from '../lib/checks.ts';
import { causalClaim, claimsFix, mutationLine, numbers, shas } from '../lib/claims.ts';
import { askRate, asksSince } from '../lib/journal.ts';

/** Records a bash tool call the way the hook does. */
const bash = (record: TurnRecord, command: string, returncode = 0, stdout = ''): void => {
  recordTool(record, 'bash', { command }, { returncode, stdout });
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

  bash(record, 'uv run pytest tests/core', 0, '42/42 passed');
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

test('a ratio and a thousands count are read in text order, a plain integer is not', () => {
  assert.deepEqual(numbers('Suite: 42/42 passed, 1,405 assertions, 0 skipped.'), [ '42/42', '1,405' ]);
  assert.deepEqual(numbers('3 files changed, 12 insertions'), []);
  assert.deepEqual(numbers('Ran on 2026/12/06 in docs/12/notes.md'), []);
});

test('a commit sha is read in lower case, a bare number and a hex word are not', () => {
  assert.deepEqual(shas('Landed in 512CDDE and 1cd9164.'), [ '512cdde', '1cd9164' ]);
  assert.deepEqual(shas('generation 0000000000008253, a decade, faced'), []);
});

test('a complete mutation line gives the five keys, a line missing one gives none', () => {
  const complete = mutationLine(
    'mutation: broke=pytest -k cache red=2 failed revert=512cdde green=42/42 passed diff=clean',
  );

  assert.deepEqual(complete, {
    broke: 'pytest -k cache',
    red: '2 failed',
    revert: '512cdde',
    green: '42/42 passed',
    diff: 'clean',
  });
  assert.deepEqual(
    mutationLine('mutation: broke=pytest red=2 failed revert=512cdde green=42/42'),
    null,
  );
  assert.deepEqual(mutationLine('Fixed. Tests pass.'), null);
});

test('a sentence that explains a behaviour is flagged, one that does not is not', () => {
  assert.equal(
    causalClaim('The suite is green now. The suite failed because the parser dropped trailing newlines.'),
    'The suite failed because the parser dropped trailing newlines.',
  );
  assert.equal(causalClaim('I could not run the tests because the database is down.'), null);
  assert.equal(causalClaim('The build did not fail because of the stale lock.'), null);
});

test('a verified fix is a fix claim, a plain fix is not', () => {
  for (const text of [
    'The fix is verified by the new test.',
    'I verified the fix against the reproduction.',
    'Fixed and verified.',
    'The regression test proves the fix.',
  ]) {
    assert.ok(claimsFix(text), text);
  }

  for (const text of [ 'Fixed the parser.', 'Tests pass: 42/42.', 'The ticket is closed.' ]) {
    assert.ok(!claimsFix(text), text);
  }
});

test('a fix claim without a mutation record is refused once', () => {
  const record = freshRecord();
  const reason = refusal(record, 'The fix is verified by the new test.');

  assert.match(reason ?? '', /mutation record/);
  assert.equal(true, record.mutation_asked);
  assert.equal(null, refusal(record, 'The fix is verified by the new test.'));
});

test('a fix claim with a complete mutation record is accepted', () => {
  const record = freshRecord();

  record.mutation = mutationLine(
    'mutation: broke=pytest -k cache red=2 failed revert=512cdde green=42/42 passed diff=clean',
  );
  assert.equal(null, refusal(record, 'The fix is verified by the new test.'));
});

test('a cited sha no output carried is refused until the output shows it', () => {
  const record = freshRecord();
  const reason = refusal(record, 'Landed in 512cdde.');

  assert.match(reason ?? '', /You cited 512cdde/);
  recordTool(record, 'bash', { command: 'git log --oneline -1' }, { stdout: '512cdde G3' });
  assert.equal(null, refusal(record, 'Landed in 512cdde.'));
});

test('a causal claim is refused until the reviewer pass ran', () => {
  const record = freshRecord();
  const text = 'The suite failed because the parser dropped trailing newlines.';
  const reason = refusal(record, text);

  assert.match(reason ?? '', /Have the reviewer subagent check it/);
  assert.ok(!(reason ?? '').includes('..'), reason ?? '');
  assert.match(reason ?? '', /`\[tools\.task\] allowlist`/);
  assert.equal(true, record.causal_asked);
  assert.equal(null, refusal(record, text));

  const reviewed = freshRecord();

  recordTool(reviewed, 'task', { agent: 'reviewer' }, null);
  assert.equal(true, reviewed.reviewer_pass);
  assert.equal(null, refusal(reviewed, text));
});

test('a read result counts its bytes and its truncation', () => {
  const record = freshRecord();

  recordTool(record, 'read_file', { path: 'src/a.py' }, { content: 'abc', was_truncated: true });
  recordTool(record, 'read_file', { path: 'src/b.py' }, { content: 'de', was_truncated: false });
  recordTool(record, 'read_file', { path: 'src/c.py' }, null);
  assert.deepEqual([ record.read_bytes, record.reads_truncated ], [ 5, 1 ]);
});

test('one deny carries every reason that applies', () => {
  const record = freshRecord();

  recordTool(record, 'edit', { file_path: 'src/lib.rs' }, null);

  const reason = refusal(record, 'Tests pass. Landed in 512cdde.');

  assert.match(reason ?? '', /no test command ran in this turn/);
  assert.match(reason ?? '', /You cited 512cdde/);
  assert.match(reason ?? '', /src\/lib\.rs/);
});

test('the record file carries every key in one order, and loads back', () => {
  const fresh = dumpRecord(freshRecord());

  assert.equal(
    fresh,
    '{"untested_edits": [], "ran_tests": false, "last_test_failed": false, "retries": 0, ' +
      '"turn_started_at": null, "asks": 0, "claimed_numbers": [], "claimed_shas": [], ' +
      '"seen_numbers": [], "seen_shas": [], "mutation": null, "mutation_asked": false, ' +
      '"read_bytes": 0, "reads_truncated": 0, "causal_claim": null, "causal_asked": false, ' +
      '"reviewer_pass": false}',
  );

  const saved = freshRecord(1796000000000);

  saved.mutation = { broke: 'a', red: 'b', revert: '512cdde', green: 'd', diff: 'e' };
  saved.causal_claim = 'The suite failed because the parser dropped trailing newlines.';
  saved.asks = 3;
  assert.deepEqual(loadRecord(dumpRecord(saved)), saved);
});

test('the clock a turn starts on can be pinned', () => {
  assert.equal(1796000000000, nowMs('1796000000000'));
  assert.ok(0 < nowMs(undefined));
});

test('the ask count reads the newest generation that holds approvals', () => {
  const home = mkdtempSync(join(tmpdir(), 'mistty-checks-journal-'));

  try {
    const folder = join(home, 'logs', 'session', 'unified', 's1', 'journal');

    mkdirSync(folder, { recursive: true });
    const lines = [ 1000, 2000, 3000, 4000, 5000 ].map(created =>
      JSON.stringify({
        type: 'callback_registered',
        payload: { kind: 'approval', routing: { createdAt: created } },
      }),
    );

    writeFileSync(join(folder, '0000000000000001.jsonl'), `${lines.join('\n')}\n`, 'utf8');
    writeFileSync(join(folder, '0000000000000002.jsonl'), `${lines[4] as string}\n`, 'utf8');
    assert.equal(1, asksSince(home, 's1', 0));
    assert.equal(0, asksSince('nowhere', 's1', 0));
    assert.equal(0, asksSince(home, 's1', null));

    writeFileSync(join(folder, '0000000000000002.jsonl'), '', 'utf8');
    assert.equal(5, asksSince(home, 's1', 0));
    assert.equal(2, asksSince(home, 's1', 4000));
    assert.equal(0, asksSince(home, 's1', 6000));
    assert.equal(2 * 3_600_000 / 2000, askRate(2, 2000));
    assert.equal(0, askRate(6, 0));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
