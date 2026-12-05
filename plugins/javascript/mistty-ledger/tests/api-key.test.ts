/**
 * The key reader: the environment first, then Vibe's keyring entry.
 *
 * Run: node --test plugins/javascript/mistty-ledger/tests/api-key.test.ts
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { apiKey, keyringValue } from '../lib/api-key.ts';

const answering = (stdout: string, calls: string[][]) => (command: string, args: string[]): string => {
  calls.push([ command, ...args ]);

  return stdout;
};

describe('api key', () => {
  test('the environment wins over the keyring', () => {
    assert.equal(apiKey('PLUGIN_TEST_KEY', { PLUGIN_TEST_KEY: 'from-env', VIBE_TEST_DISABLE_KEYRING: '1' }), 'from-env');
  });

  test('no variable or a disabled keyring reads nothing', () => {
    assert.equal(apiKey(null, {}), null);
    assert.equal(apiKey('PLUGIN_TEST_KEY', { VIBE_TEST_DISABLE_KEYRING: '1' }), null);
  });

  test('the macOS keychain entry Vibe stored is read', () => {
    const calls: string[][] = [];

    assert.equal(keyringValue('PLUGIN_TEST_KEY', {}, 'darwin', answering('from-keyring\n', calls)), 'from-keyring');
    assert.deepEqual(calls, [
      [ '/usr/bin/security', 'find-generic-password', '-s', 'ai.mistral.vibe', '-a', 'PLUGIN_TEST_KEY', '-w' ],
    ]);
  });

  test('the secret service entry is read elsewhere', () => {
    const calls: string[][] = [];

    assert.equal(keyringValue('PLUGIN_TEST_KEY', {}, 'linux', answering('from-keyring', calls)), 'from-keyring');
    assert.deepEqual(calls, [
      [ 'secret-tool', 'lookup', 'service', 'ai.mistral.vibe', 'username', 'PLUGIN_TEST_KEY' ],
    ]);
  });

  test('an empty answer or a failing command is no key', () => {
    assert.equal(keyringValue('PLUGIN_TEST_KEY', {}, 'darwin', answering('', [])), null);
    assert.equal(keyringValue('PLUGIN_TEST_KEY', {}, 'darwin', () => {
      throw new Error('exit 44');
    }), null);
  });
});
