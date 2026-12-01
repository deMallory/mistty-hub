/**
 * Rows for lib/edit-check.ts: the Rust regex scan, the path helpers and
 * the edited-path read, ported from the Python twin's CheckEdit rows that do
 * not need a subprocess (those live in the shared fixtures).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editedPath, regexFindings } from '../lib/edit-check.ts';
import { pyJoin } from '../utils/py-join.ts';

test('a lookahead in a rust regex is found with its line', () => {
  const source = 'let r = Regex::new(r"foo(?=bar)").unwrap();\n';
  const findings = regexFindings('lib.rs', source);

  assert.deepEqual(findings, [
    'lib.rs:1: lookahead `(?=` in a Regex::new literal; the regex crate rejects it at run time',
  ]);
});

test('every unsupported construct is labelled, in a raw and a plain literal', () => {
  const source = 'let r = Regex::new(r"(?<=a)b(?>c)\\1\\k<n>d{1}+e*+").unwrap();\nlet s = Regex::new("(?:a)\\\\1");\n';
  const findings = regexFindings('multi.rs', source);

  assert.deepEqual(findings, [
    'multi.rs:1: lookbehind `(?<=` in a Regex::new literal; the regex crate rejects it at run time',
    'multi.rs:1: atomic group `(?>` in a Regex::new literal; the regex crate rejects it at run time',
    'multi.rs:1: backreference `\\1` in a Regex::new literal; the regex crate rejects it at run time',
    'multi.rs:1: named backreference `\\k<` in a Regex::new literal; the regex crate rejects it at run time',
    'multi.rs:1: possessive quantifier `}+` in a Regex::new literal; the regex crate rejects it at run time',
    'multi.rs:1: possessive quantifier `*+` in a Regex::new literal; the regex crate rejects it at run time',
    'multi.rs:2: backreference `\\1` in a Regex::new literal; the regex crate rejects it at run time',
  ]);
});

test('a clean regex literal yields nothing', () => {
  assert.deepEqual([], regexFindings('ok.rs', 'Regex::new(r"a+b")\n'));
  assert.deepEqual([], regexFindings('ok.rs', 'RegexBuilder::new(r#"a{2,}"#).case_insensitive(true)\n'));
});

test('a hash-delimited raw literal matches its own hashes only', () => {
  assert.deepEqual([], regexFindings('ok.rs', 'Regex::new(r#"a"b"#)\n'));
});

test('the edited path reads file_path then path', () => {
  assert.equal('a.py', editedPath({ file_path: 'a.py', path: 'b.py' }));
  assert.equal('b.py', editedPath({ file_path: '', path: 'b.py' }));
  assert.equal('b.py', editedPath({ path: 'b.py' }));
  assert.equal(null, editedPath({ path: 5 }));
  assert.equal(null, editedPath(null));
  assert.equal(null, editedPath('x'));
});

test('pyJoin joins like pathlib division', () => {
  assert.equal('/proj/src/app.py', pyJoin('/proj', 'src/app.py'));
  assert.equal('/src/app.py', pyJoin('/', 'src/app.py'));
  assert.equal('/abs/x', pyJoin('/proj', '/abs/x'));
  assert.equal('/proj/a/b/c', pyJoin('/proj', 'a//b/./c'));
  assert.equal('/a/../b', pyJoin('/a', '../b'));
});
