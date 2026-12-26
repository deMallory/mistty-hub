/**
 * Rows for the cross-twin text, hash, budget, path and portability parity.
 * The Python outputs come from one subprocess per group, so both twins are
 * compared on the exact same inputs.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Store, contentHash, flips, fingerprint, makeRecord, memoryRoot, recallText, terms, vibeHome } from '../lib/memory-store.ts';
import { CheckError, parseCheck, portabilityRefusal } from '../lib/rule-check.ts';
import { normalize } from '../utils/text.ts';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const PY_LIB = join(ROOT, 'plugins', 'python', 'mistty-memory', 'lib');

/** Runs a Python snippet with the twin's lib on sys.path, feeding stdin and reading stdout. */
const python = (code: string, input: string): string => {
  const done = spawnSync('python3', [ '-c', code, PY_LIB ], { input, encoding: 'utf8' });

  assert.equal(done.status, 0, done.stderr);

  return done.stdout;
};

const REFUSALS: [string, string][] = [
  [ '\\d+', '\\d means different things in the Python and JavaScript twins.' ],
  [ '\\s+', '\\s means different things in the Python and JavaScript twins.' ],
  [ '\\w+', '\\w means different things in the Python and JavaScript twins.' ],
  [ '\\bword\\b', '\\b means different things in the Python and JavaScript twins.' ],
  [ '\\D', '\\D means different things in the Python and JavaScript twins.' ],
  [ '\\S', '\\S means different things in the Python and JavaScript twins.' ],
  [ '\\W', '\\W means different things in the Python and JavaScript twins.' ],
  [ '\\B', '\\B means different things in the Python and JavaScript twins.' ],
  [ '(?-i:x)', '(?-i: means different things in the Python and JavaScript twins.' ],
  [ '(?i:x)', '(?i: means different things in the Python and JavaScript twins.' ],
  [ '\\N{LATIN SMALL LETTER A}', '\\N{LATIN SMALL LETTER A} means different things in the Python and JavaScript twins.' ],
  [ '(a)(?(1)b|c)', '(?(... means different things in the Python and JavaScript twins.' ],
  [ '\\p{L}', '\\p{L} means different things in the Python and JavaScript twins.' ],
  [ '\\P{L}', '\\P{L} means different things in the Python and JavaScript twins.' ],
];

test('regex portability: new nonportable constructs refuse identically in both twins', () => {
  const py = python(
    'import json, sys\nsys.path.insert(0, sys.argv[1])\nimport rule_check\n'
    + 'values = json.loads(sys.stdin.read())\n'
    + 'print(json.dumps([rule_check.portability_refusal(v) for v in values]))\n',
    JSON.stringify(REFUSALS.map(([ value ]) => value)),
  ) as string;

  const expected = JSON.parse(py) as (string | null)[];

  REFUSALS.forEach(([ value, reason ], i) => {
    assert.equal(portabilityRefusal(value), reason, value);
    assert.equal(expected[i], reason, value);
    assert.throws(
      () => parseCheck({ kind: 'reply_regex', value }),
      (error: unknown) => error instanceof CheckError && error.message === reason,
      value,
    );
  });

  for (const value of [ 'rm +-rf', 'full (test )?suite', '(?<=a)b', '(?<!a)b' ]) {
    const check = { kind: 'reply_regex', value };

    assert.deepEqual(parseCheck(check), check);
  }
});

test('text parity: normalize, hashes, flips and terms match Python on Unicode samples', () => {
  const samples = [
    'Tables, NOT lists!\n(Said twice.)',
    'a\u0085b',
    'a\x1cb',
    'a\x1db',
    'a\x1eb',
    'a\x1fb',
    'a\ufeffb',
    'Ⅷ Ⅶ ٢ ٣ ² ³ 1 10',
    '𐐀 a',
    `deploys ${ '😀'.repeat(20)}`,
  ];
  const pairs: [string, string][] = [
    [ 'Ⅷ', 'Ⅶ' ],
    [ '١', '٢' ],
    [ '²', '³' ],
    [ 'run it always', 'run it never' ],
    [ '10', '20' ],
  ];
  const py = python(
    'import json, sys\nsys.path.insert(0, sys.argv[1])\nimport memory_store as ms\n'
    + 'data = json.loads(sys.stdin.read())\n'
    + 'out = {\n'
    + '  "content_hash": [ms.content_hash("k", s) for s in data["samples"]],\n'
    + '  "fingerprint": [ms.fingerprint(s) for s in data["samples"]],\n'
    + '  "normalize": [ms.normalize(s) for s in data["samples"]],\n'
    + '  "terms": [ms.terms(s) for s in data["samples"]],\n'
    + '  "flips": [ms.flips(a, b) for a, b in data["pairs"]],\n'
    + '}\nprint(json.dumps(out))\n',
    JSON.stringify({ samples, pairs }),
  );
  const expected = JSON.parse(py) as {
    content_hash: string[];
    fingerprint: string[];
    normalize: string[];
    terms: string[][];
    flips: boolean[];
  };

  samples.forEach((sample, i) => {
    assert.equal(normalize(sample), expected.normalize[i], JSON.stringify(sample));
    assert.equal(fingerprint(sample), expected.fingerprint[i], JSON.stringify(sample));
    assert.equal(contentHash('k', sample), expected.content_hash[i], JSON.stringify(sample));
    assert.deepEqual(terms(sample), expected.terms[i], JSON.stringify(sample));
  });
  pairs.forEach(([ left, right ], i) => {
    assert.equal(flips(left, right), expected.flips[i], `${left} / ${right}`);
  });
});

test('content hash folds U+0085 and 0x1c-0x1f like Python, and keeps BOM distinct', () => {
  const plain = contentHash('k', 'a b');

  assert.equal(plain, '616c0e41e899bc19');

  for (const separator of [ ' ', '\t', '\n', '\r', '\v', '\f', '\u0085', '\x1c', '\x1d', '\x1e', '\x1f', '\u00a0', '\u2003', '\u3000' ]) {
    assert.equal(contentHash('k', `a${separator}b`), plain, JSON.stringify(separator));
  }

  assert.notEqual(contentHash('k', 'a\ufeffb'), plain);
});

test('recall budget counts code points, so a 3000-emoji rule is recalled like Python', () => {
  const statement = `deploys ${ '😀'.repeat(3000)}`;
  const rec = makeRecord({ type_: 'rule', scope: 'repo', subject: 'emoji', statement });
  const [ text, hashes ] = recallText('deploys', [ rec ], new Set());

  assert.ok((text ?? '').includes(statement));
  assert.deepEqual(hashes, [ rec.content_hash ]);
});

test('~user paths expand to the account home like Python', () => {
  const username = os.userInfo().username;
  const home = os.userInfo().homedir;

  assert.equal(vibeHome('~'), home);
  assert.equal(vibeHome('~/x'), join(home, 'x'));
  assert.equal(vibeHome(`~${username}/vibe-parity`), join(home, 'vibe-parity'));
  assert.equal(vibeHome(`~${username}`), home);
  assert.throws(() => vibeHome('~no-such-mistty-user/x'), /Could not determine home directory/);
});

test('Store still uses the stable content hash for the memory fixtures', () => {
  const rec = makeRecord({ type_: 'rule', scope: 'repo', subject: 'release-notes', statement: 'Every release note names the migration step.' });

  assert.equal(rec.content_hash, '1c673d65f9e5e7d5');
  assert.equal(memoryRoot('/tmp/vibe-home'), join('/tmp/vibe-home', 'mistty-hub', 'memory'));
  assert.equal(Store.forScope('global', '/tmp/repo', '/tmp/root').path, join('/tmp/root', 'global', 'records.jsonl'));
});
