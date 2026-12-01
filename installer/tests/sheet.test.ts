/**
 * The reading sheet's data: what one plugin's README and hooks file turn
 * into, read from a fake hub tree so the real checkout stays untouched.
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { listRows, readSheet } from '../dist/lib/add.js';
import type { Row } from '../dist/types/screen.js';

/** The gates README, as the hub holds it: heading, lead, install line, legal note. */
const GATES_README = `# mistty-gates

Modes and gates for Vibe: source edits are refused until you approve, from your own terminal.

Install: \`python3 scripts/install.py mistty-gates\`, then \`alias mistty-gov='python3 ~/.vibe/plugins/mistty-gates/bin/mistty-gov.py'\`. Stdlib only. Tests, from the hub root: \`python3 -m unittest discover -s plugins/python/mistty-gates/tests\`

In the folder you start Vibe in: \`mistty-gov mode work\`, then \`mistty-gov approve\` once the plan is right. \`status\` shows the gates; \`off\` turns them off. No mode set means the gate is off. The modes: [MODES.md](MODES.md).

A model that writes the state file through an obfuscated shell command gets past the gate; keep bash on ask.

Unofficial community project: not affiliated with or endorsed by Mistral AI. The Mistral name, trademarks and logos are the property of Mistral AI.
`;

/** The gates hooks file: two entries, two types. */
const GATES_HOOKS = `# Every tool call, in root sessions and subagents alike: a child edits the same
# folder, so it meets the same gate.
[[hooks]]
name = "gate"
type = "pre_tool"
timeout = 20
description = "Refuses edits, secrets and staged conflict markers the project's mode forbids"
command = "python3 \\"\${PLUGIN_ROOT}/hooks/gate.py\\""

# Once per user message: tells the model the mode and what the user must run.
[[hooks]]
name = "mode-banner"
type = "pre_agent"
timeout = 10
description = "Adds the current mode and gates as context only the model sees"
command = "python3 \\"\${PLUGIN_ROOT}/hooks/banner.py\\"
`;

/** A fake hub holding one plugin folder per language tree. */
const fakeHub = (): string => {
  const hub = mkdtempSync(join(tmpdir(), 'mistty-hub-sheet-'));

  return hub;
};

/** One plugin folder with a manifest, and the files the sheet reads. */
const writePlugin = (hub: string, lang: 'python' | 'javascript', name: string, readme: string | null, hooks: string | null): void => {
  const folder = join(hub, 'plugins', lang, name);

  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'plugin.json'), JSON.stringify({ name, version: '0.1.0' }), 'utf8');

  if (null !== readme) {
    writeFileSync(join(folder, 'README.md'), readme, 'utf8');
  }

  if (null !== hooks) {
    mkdirSync(join(folder, 'ai.mistral.vibe'), { recursive: true });
    writeFileSync(join(folder, 'ai.mistral.vibe', 'hooks.toml'), hooks, 'utf8');
  }
};

test('the sheet reads two sentences, the hook types, the folder and the page', () => {
  const hub = fakeHub();

  writePlugin(hub, 'python', 'mistty-gates', GATES_README, GATES_HOOKS);
  writePlugin(hub, 'javascript', 'mistty-gates', GATES_README, null);

  try {
    const row: Row = { name: 'mistty-gates', description: '', langs: [ 'python', 'javascript' ] };
    const sheet = readSheet(hub, row);

    assert.equal(
      'Modes and gates for Vibe: source edits are refused until you approve, from your own terminal. In the folder you start Vibe in: mistty-gov mode work, then mistty-gov approve once the plan is right.',
      sheet.lead,
    );
    assert.equal('pre_tool', sheet.shownAt);
    assert.deepEqual([ 'pre_tool', 'pre_agent' ], sheet.binds);
    assert.equal('plugins/python/mistty-gates', sheet.folder);
    assert.equal('https://github.com/deMallory/mistty-hub/blob/main/openwiki/plugins/mistty-gates.md', sheet.url);
  } finally {
    rmSync(hub, { recursive: true, force: true });
  }
});

test('a plugin without hooks omits both hook lines, and the folder follows the twin', () => {
  const hub = fakeHub();

  writePlugin(hub, 'javascript', 'openwiki', '# openwiki\n\nOpenWiki as a plugin. It wraps the CLI.\n', null);

  try {
    const row: Row = { name: 'openwiki', description: '', langs: [ 'javascript' ] };
    const sheet = readSheet(hub, row);

    assert.equal('OpenWiki as a plugin. It wraps the CLI.', sheet.lead);
    assert.equal(null, sheet.shownAt);
    assert.equal(null, sheet.binds);
    assert.equal('plugins/javascript/openwiki', sheet.folder);
  } finally {
    rmSync(hub, { recursive: true, force: true });
  }
});

test('the catalog clause skips a leading legal line and keeps the first sentence', () => {
  const hub = fakeHub();

  writePlugin(
    hub,
    'python',
    'mistty-tmux',
    '# mistty-tmux\n\nUnofficial community project: not affiliated.\n\nShows the session in the pane border. Needs tmux.\n',
    null,
  );

  try {
    const row = listRows(hub).find(item => 'mistty-tmux' === item.name);

    assert.equal('Shows the session in the pane border.', row?.description);
  } finally {
    rmSync(hub, { recursive: true, force: true });
  }
});

test('one sentence stands alone, and a missing README leaves the sheet empty', () => {
  const hub = fakeHub();

  writePlugin(hub, 'python', 'mistty-bare', 'One line only, no second sentence here.\n', null);
  writePlugin(hub, 'python', 'mistty-quiet', null, null);

  try {
    const bare = readSheet(hub, { name: 'mistty-bare', description: '', langs: [ 'python' ] });
    const quiet = readSheet(hub, { name: 'mistty-quiet', description: '', langs: [ 'python' ] });

    assert.equal('One line only, no second sentence here.', bare.lead);
    assert.equal('', quiet.lead);
  } finally {
    rmSync(hub, { recursive: true, force: true });
  }
});
