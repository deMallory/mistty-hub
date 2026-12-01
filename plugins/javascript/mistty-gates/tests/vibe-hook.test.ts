import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { leafToolName, parseEvent, parentSessionId, projectDir } from '../../../../shared/javascript/vibe-hook.ts';

const hookUrl = new URL('../../../../shared/javascript/vibe-hook.ts', import.meta.url).href;

test('projectDir reads cwd from the event, never process.cwd()', () => {
  assert.equal('/repo', projectDir({ cwd: '/repo' }));
  assert.equal(null, projectDir({}));
  assert.equal(null, projectDir({ cwd: 42 }));
});

test('parentSessionId is set only in a subagent session', () => {
  assert.equal('p1', parentSessionId({ parent_session_id: 'p1' }));
  assert.equal(null, parentSessionId({ parent_session_id: null }));
  assert.equal(null, parentSessionId({}));
});

test('leafToolName strips the tool namespace', () => {
  assert.equal('write_file', leafToolName({ tool_name: 'file_system.write_file' }));
  assert.equal(null, leafToolName({}));
  assert.equal(null, leafToolName({ tool_name: '' }));
});

test('parseEvent maps empty, invalid and non-object input to {}', () => {
  for (const text of [ '', 'not json', '42', '[1, 2]' ]) {
    assert.deepEqual({}, parseEvent(text));
  }

  assert.deepEqual({ tool_name: 'file_system.bash' }, parseEvent('{"tool_name":"file_system.bash"}'));
});

test('readEvent and writeReply round-trip through a real subprocess', () => {
  const script = `
    const { readEvent, writeReply } = await import(String(process.env.HOOK_URL));
    writeReply({ tool: (await readEvent()).tool_name ?? null });
  `;

  const done = spawnSync(process.execPath, [ '--input-type=module', '-e', script ], {
    input: JSON.stringify({ tool_name: 'file_system.write_file' }),
    encoding: 'utf8',
    env: { ...process.env, HOOK_URL: hookUrl },
  });

  assert.equal(0, done.status);
  assert.deepEqual({ tool: 'file_system.write_file' }, JSON.parse(done.stdout));
});
