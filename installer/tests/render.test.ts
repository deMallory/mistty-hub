/**
 * Geometry for the installer screens. Every frame is a fixed grid: the line
 * count is the height, every line is the width, and a step replaces the
 * body instead of drawing a card over the list.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { ACCENT, ACTIVE_BG, INK, SECONDARY } from '../dist/constants/palette.js';
import { LOAD_THEM, NO_MATCH, SELECT_ONE } from '../dist/constants/messages.js';
import { doneFrame, installFrame, languageFrame, pickerFrame, reviewFrame, sheetFrame, visible } from '../dist/lib/screen.js';
import { matchAt } from '../dist/lib/picker.js';
import type { Card, Row } from '../dist/types/screen.js';

const NAMES = [
  'mistty-checks',
  'mistty-decisions',
  'mistty-gates',
  'mistty-herdr',
  'mistty-hub',
  'mistty-memory',
  'mistty-sandbox',
  'mistty-skills',
  'mistty-style',
  'mistty-theme-patcher',
  'mistty-tmux',
  'openwiki',
] as const;

const ROWS: readonly Row[] = NAMES.map(name => ({
  name,
  description: `${name} does one job.`,
  langs: [ 'python', 'javascript' ],
}));

const CARDS: readonly Card[] = [
  { lang: 'python', count: 12 },
  { lang: 'javascript', count: 9 },
];

const INSTALLED: ReadonlySet<string> = new Set([ 'mistty-checks', 'mistty-memory' ]);

/** The gates sheet, as the hub reads it. */
const GATES_SHEET = {
  lead: 'Modes and gates for Vibe: source edits are refused until you approve, from your own terminal. In the folder you start Vibe in: mistty-gov mode work, then mistty-gov approve once the plan is right.',
  shownAt: 'pre_tool',
  binds: [ 'pre_tool', 'pre_agent' ],
  folder: 'plugins/python/mistty-gates',
  url: 'https://github.com/deMallory/mistty-hub/blob/main/openwiki/plugins/mistty-gates.md',
};

const plain = (text: string): string => text.replace(/\x1b\]8;[^\x07\x1b]*(?:\x1b\\|\x07)/g, '').replace(/\x1b\[[0-9;]*m/g, '');

const rgb = (hex: string): string => {
  const value = hex.slice(1);
  const bytes = [ 0, 2, 4 ].map(index => Number.parseInt(value.slice(index, index + 2), 16));

  return bytes.join(';');
};

const assertGrid = (lines: readonly string[], width: number, height: number): void => {
  assert.equal(height, lines.length);

  for (const line of lines) {
    assert.equal(width, visible(line));
    assert.equal(false, line.includes('\x1b[0m'));
    assert.equal(true, line.endsWith('\x1b[49m'));
  }
};

const frameText = (lines: readonly string[]): string => lines.map(plain).join('\n');

/** The hint line: bold amber keys, resting verbs, three spaces between groups. */
const assertHint = (line: string, text: string): void => {
  assert.equal(text, plain(line).trimEnd());
  assert.equal(true, line.includes('\x1b[1m'));
  assert.equal(true, line.includes(`\x1b[1m\x1b[38;2;${rgb(ACCENT)}m`));
  assert.equal(true, line.includes(`\x1b[38;2;${rgb(SECONDARY)}m`));
};

test('the 80 by 24 plugin frame is one line per plugin', () => {
  const frame = pickerFrame({
    rows: ROWS,
    cursor: 1,
    selected: new Set([ 'mistty-gates' ]),
    installed: INSTALLED,
    fullCount: ROWS.length,
    query: '',
    typing: false,
    notice: '',
    width: 80,
    height: 24,
  });

  assertGrid(frame, 80, 24);
  const text = frameText(frame);
  const decisions = plain(frame.find(line => plain(line).includes('mistty-decisions')) ?? '');
  const gates = frame.find(line => plain(line).includes('mistty-gates')) ?? '';
  const checks = frame.find(line => plain(line).includes('mistty-checks')) ?? '';

  assert.equal(true, plain(frame[ 0 ] ?? '').startsWith('◆ mistty-hub'));
  assert.equal(true, plain(frame[ 0 ] ?? '').endsWith('Catalog'));
  assert.equal('', plain(frame[ 1 ] ?? '').trimEnd());
  assert.equal(true, plain(frame[ 2 ] ?? '').includes('/ filter the hub'));
  assert.equal('', plain(frame[ 3 ] ?? '').trimEnd());
  assert.equal(true, plain(frame[ 4 ] ?? '').includes('mistty-checks'));
  assert.equal(true, plain(frame[ 15 ] ?? '').includes('openwiki'));
  assert.equal('', plain(frame[ 16 ] ?? '').trimEnd());
  assert.equal(true, plain(frame[ 17 ] ?? '').includes('1 to 12 of 12   ·   2 installed   ·   1 picked'));
  assertHint(frame[ 23 ] ?? '', 'up/down move   space toggle   / filters   enter reads   i installs');
  assert.equal(false, text.includes('━━━'));
  assert.equal(false, text.includes('⟨'));
  assert.equal(false, text.includes('❬'));
  assert.equal(false, frame.some(line => line.includes(`48;2;${rgb(ACTIVE_BG)}`)));
  assert.equal('>', decisions[ 1 ]);
  assert.equal(' ', decisions[ 3 ]);
  assert.equal('●', plain(gates)[ 3 ]);
  assert.equal('✓', plain(checks)[ 3 ]);
  assert.equal(true, gates.includes(`38;2;${rgb(ACCENT)}`));
  assert.equal(true, checks.includes(`38;2;${rgb(ACCENT)}`));
  assert.equal(false, decisions.includes(`38;2;${rgb(ACCENT)}`));
  assert.equal(true, text.includes('mistty-checks does one job.'));
  assert.equal(gates.indexOf('\x1b[49m'), gates.lastIndexOf('\x1b[49m'));
});

test('a 60 by 20 frame still holds the catalog', () => {
  const frame = pickerFrame({
    rows: ROWS,
    cursor: 0,
    selected: new Set(),
    installed: new Set(),
    fullCount: ROWS.length,
    query: '',
    typing: false,
    notice: '',
    width: 60,
    height: 20,
  });

  assertGrid(frame, 60, 20);
  const text = frameText(frame);

  assert.equal(true, text.includes('mistty-checks'));
  assert.equal(true, text.includes('openwiki'));
  assert.equal(true, text.includes('1 to 12 of 12   ·   0 installed   ·   0 picked'));
  assertHint(frame[ 19 ] ?? '', 'up/down move   space toggle   / filters   enter reads');
});

test('a filter replaces the placeholder and narrows the window', () => {
  const frame = pickerFrame({
    rows: ROWS.filter(row => null !== matchAt(row.name, 'tmux')),
    cursor: 0,
    selected: new Set(),
    installed: new Set(),
    fullCount: ROWS.length,
    query: 'tmux',
    typing: true,
    notice: '',
    width: 80,
    height: 24,
  });
  const text = frameText(frame);
  const filter = frame[ 2 ] ?? '';
  const tmux = frame.find(line => plain(line).includes('mistty-tmux')) ?? '';

  assert.equal(true, plain(filter).startsWith('/ tmux'));
  assert.equal(true, filter.includes(`48;2;${rgb(ACCENT)}m`));
  assert.equal(false, text.includes('filter the hub'));
  assert.equal(true, text.includes('mistty-tmux'));
  assert.equal(false, text.includes('mistty-checks'));
  assert.equal(true, tmux.includes(`38;2;${rgb(ACCENT)}m`));
  assert.equal(true, plain(frame[ 23 ] ?? '').includes('type refines   esc clears   enter keeps the matches'));
  assert.equal(true, text.includes('1 to 1 of 12   ·   0 installed   ·   0 picked'));
});

test('a kept filter holds its query without the block', () => {
  const frame = pickerFrame({
    rows: ROWS.filter(row => null !== matchAt(row.name, 'tmux')),
    cursor: 0,
    selected: new Set([ 'mistty-tmux' ]),
    installed: new Set([ 'mistty-tmux' ]),
    fullCount: ROWS.length,
    query: 'tmux',
    typing: false,
    notice: '',
    width: 80,
    height: 24,
  });
  const filter = frame[ 2 ] ?? '';

  assert.equal('/ tmux', plain(filter).trimEnd());
  assert.equal(false, filter.includes(`48;2;${rgb(ACCENT)}m`));
  assert.equal(false, filter.includes(`38;2;${rgb(INK)}m`));
  assert.equal(true, plain(frame[ 23 ] ?? '').includes('up/down move   space toggle   esc clears the filter   enter reads'));
});

test('no match replaces the status with the accent notice', () => {
  const frame = pickerFrame({
    rows: [],
    cursor: 0,
    selected: new Set(),
    installed: new Set(),
    fullCount: ROWS.length,
    query: 'zzz',
    typing: true,
    notice: '',
    width: 80,
    height: 24,
  });
  const text = frameText(frame);
  const notice = frame.find(line => plain(line).includes(NO_MATCH)) ?? '';

  assert.equal(true, text.includes(NO_MATCH));
  assert.equal(true, notice.includes(`38;2;${rgb(ACCENT)}m`));
  assert.equal(true, plain(frame[ 23 ] ?? '').includes('type refines   esc clears'));
  assert.equal(false, text.includes('of 12'));
});

test('the mark prefers installed, and a picked install still counts as picked', () => {
  const frame = pickerFrame({
    rows: ROWS,
    cursor: 0,
    selected: new Set([ 'mistty-checks' ]),
    installed: new Set([ 'mistty-checks' ]),
    fullCount: ROWS.length,
    query: '',
    typing: false,
    notice: '',
    width: 80,
    height: 24,
  });
  const checks = plain(frame.find(line => plain(line).includes('mistty-checks')) ?? '');
  const text = frameText(frame);

  assert.equal('✓', checks[ 3 ]);
  assert.equal(true, text.includes('1 to 12 of 12   ·   1 installed   ·   1 picked'));
});

test('Enter with nothing selected replaces the status with the notice', () => {
  const frame = pickerFrame({
    rows: ROWS,
    cursor: 0,
    selected: new Set(),
    installed: new Set(),
    fullCount: ROWS.length,
    query: '',
    typing: false,
    notice: SELECT_ONE,
    width: 80,
    height: 24,
  });
  const text = frameText(frame);

  assert.equal(true, text.includes(SELECT_ONE));
  assert.equal(false, text.includes('1 to 12 of 12'));
});

test('the window follows the cursor', () => {
  const frame = pickerFrame({
    rows: ROWS,
    cursor: 10,
    selected: new Set(),
    installed: new Set(),
    fullCount: ROWS.length,
    query: '',
    typing: false,
    notice: '',
    width: 80,
    height: 10,
  });
  const text = frameText(frame);

  assert.equal(true, text.includes('mistty-memory'));
  assert.equal(true, text.includes('mistty-tmux'));
  assert.equal(false, text.includes('mistty-checks'));
  assert.equal(false, text.includes('openwiki'));
  assert.equal(true, text.includes('6 to 11 of 12   ·   0 installed   ·   0 picked'));
});

test('the clause clips on a word', () => {
  const frame = pickerFrame({
    rows: [ { name: 'mistty-checks', description: 'alpha beta gamma delta epsilon', langs: [ 'python' ] } ],
    cursor: 0,
    selected: new Set(),
    installed: new Set(),
    fullCount: ROWS.length,
    query: '',
    typing: false,
    notice: '',
    width: 40,
    height: 8,
  });
  const line = plain(frame.find(item => plain(item).includes('mistty-checks')) ?? '');

  assert.equal(true, line.includes('alpha beta…'));
  assert.equal(false, line.includes('gamma'));
});

test('a markdown link contributes its label', () => {
  const frame = pickerFrame({
    rows: [ {
      name: 'openwiki',
      description: 'Wraps [OpenWiki](https://github.com/langchain-ai/openwiki) as a plugin',
      langs: [ 'python' ],
    } ],
    cursor: 0,
    selected: new Set(),
    installed: new Set(),
    fullCount: ROWS.length,
    query: '',
    typing: false,
    notice: '',
    width: 80,
    height: 8,
  });
  const line = plain(frame.find(item => plain(item).includes('openwiki')) ?? '');

  assert.equal(true, line.includes('Wraps OpenWiki as a plugin'));
  assert.equal(false, line.includes('github.com'));
});

test('the 80 by 24 sheet holds three rows and every fact', () => {
  const frame = sheetFrame({
    rows: ROWS,
    cursor: 2,
    selected: new Set(),
    installed: new Set([ 'mistty-gates' ]),
    fullCount: ROWS.length,
    sheet: GATES_SHEET,
    width: 80,
    height: 24,
  });

  assertGrid(frame, 80, 24);
  assert.equal(true, plain(frame[ 0 ] ?? '').endsWith('mistty-gates'));
  assert.equal('', plain(frame[ 1 ] ?? '').trimEnd());
  assert.equal(true, plain(frame[ 2 ] ?? '').includes('mistty-decisions'));
  assert.equal('>', plain(frame[ 3 ] ?? '')[ 1 ]);
  assert.equal('✓', plain(frame[ 3 ] ?? '')[ 3 ]);
  assert.equal(true, plain(frame[ 4 ] ?? '').includes('mistty-herdr'));
  assert.equal('', plain(frame[ 5 ] ?? '').trimEnd());

  const rule = frame[ 6 ] ?? '';

  assert.equal('-'.repeat(80), plain(rule).trimEnd());
  assert.equal(true, rule.includes(`38;2;${rgb(ACCENT)}m`));

  const head = plain(frame[ 7 ] ?? '').trimEnd();

  assert.equal(true, head.startsWith('     mistty-gates'));
  assert.equal(true, head.endsWith('Installed'));
  assert.equal(75, head.length);

  assert.equal('', plain(frame[ 8 ] ?? '').trimEnd());
  assert.equal('     Modes and gates for Vibe: source edits are refused until you approve,', plain(frame[ 9 ] ?? '').trimEnd());
  assert.equal('     from your own terminal. In the folder you start Vibe in: mistty-gov', plain(frame[ 10 ] ?? '').trimEnd());
  assert.equal('     mode work, then mistty-gov approve once the plan is right.', plain(frame[ 11 ] ?? '').trimEnd());
  assert.equal(true, (frame[ 9 ] ?? '').includes(`38;2;${rgb(INK)}m`));
  assert.equal('', plain(frame[ 12 ] ?? '').trimEnd());
  assert.equal('     shown at    pre_tool', plain(frame[ 13 ] ?? '').trimEnd());
  assert.equal('     binds       pre_tool, pre_agent', plain(frame[ 14 ] ?? '').trimEnd());
  assert.equal('     languages   python, javascript', plain(frame[ 15 ] ?? '').trimEnd());
  assert.equal('     folder      plugins/python/mistty-gates', plain(frame[ 16 ] ?? '').trimEnd());
  assert.equal('     OpenWiki    https://github.com/deMallory/mistty-hub/blob/main/', plain(frame[ 17 ] ?? '').trimEnd());
  assert.equal('                 openwiki/plugins/mistty-gates.md', plain(frame[ 18 ] ?? '').trimEnd());
  assert.equal(true, (frame[ 17 ] ?? '').includes(`38;2;${rgb(ACCENT)}m`));
  assert.equal(true, (frame[ 17 ] ?? '').includes(`\x1b]8;id=openwiki;${GATES_SHEET.url}\x1b\\`));
  assert.equal(true, (frame[ 18 ] ?? '').includes(`\x1b]8;id=openwiki;${GATES_SHEET.url}\x1b\\`));
  assert.equal(true, (frame[ 17 ] ?? '').includes('\x1b]8;;\x1b\\'));
  assert.equal(false, (frame[ 13 ] ?? '').includes('\x1b]8;'));
  assert.equal(true, (frame[ 13 ] ?? '').includes(`38;2;${rgb(SECONDARY)}m`));
  assert.equal('', plain(frame[ 19 ] ?? '').trimEnd());
  assertHint(frame[ 23 ] ?? '', 'esc closes   space toggles   i installs   o opens in browser');
  assert.equal(true, frameText(frame).includes('does one job'));
});

test('the 60 by 20 sheet keeps the cursor row, the sentences and the facts', () => {
  const frame = sheetFrame({
    rows: ROWS,
    cursor: 2,
    selected: new Set(),
    installed: new Set([ 'mistty-gates' ]),
    fullCount: ROWS.length,
    sheet: GATES_SHEET,
    width: 60,
    height: 20,
  });
  const text = frameText(frame);

  assertGrid(frame, 60, 20);
  assert.equal('', plain(frame[ 1 ] ?? '').trimEnd());
  assert.equal(true, plain(frame[ 2 ] ?? '').includes('mistty-gates'));
  assert.equal(false, text.includes('mistty-decisions'));
  assert.equal(false, text.includes('mistty-herdr'));
  assert.equal('', plain(frame[ 3 ] ?? '').trimEnd());
  assert.equal('-'.repeat(60), plain(frame[ 4 ] ?? '').trimEnd());
  assert.equal(true, plain(frame[ 5 ] ?? '').trimEnd().endsWith('Installed'));
  assert.equal('', plain(frame[ 6 ] ?? '').trimEnd());
  assert.equal('     Modes and gates for Vibe: source edits are refused', plain(frame[ 7 ] ?? '').trimEnd());
  assert.equal('     until you approve, from your own terminal. In the', plain(frame[ 8 ] ?? '').trimEnd());
  assert.equal('     folder you start Vibe in: mistty-gov mode work,', plain(frame[ 9 ] ?? '').trimEnd());
  assert.equal('     then mistty-gov approve once the plan is right.', plain(frame[ 10 ] ?? '').trimEnd());
  assert.equal('', plain(frame[ 11 ] ?? '').trimEnd());
  assert.equal('     OpenWiki    https://github.com/deMallory/', plain(frame[ 16 ] ?? '').trimEnd());
  assert.equal('                 mistty-hub/blob/main/openwiki/plugins/', plain(frame[ 17 ] ?? '').trimEnd());
  assert.equal('                 mistty-gates.md', plain(frame[ 18 ] ?? '').trimEnd());
  assert.equal(true, (frame[ 16 ] ?? '').includes(`\x1b]8;id=openwiki;${GATES_SHEET.url}\x1b\\`));
  assert.equal(true, (frame[ 18 ] ?? '').includes(`\x1b]8;id=openwiki;${GATES_SHEET.url}\x1b\\`));
  assertHint(frame[ 19 ] ?? '', 'esc closes   space toggles   i installs   o opens in browser');
});

test('a short frame drops the facts before the description', () => {
  const frame = sheetFrame({
    rows: ROWS,
    cursor: 2,
    selected: new Set(),
    installed: new Set(),
    fullCount: ROWS.length,
    sheet: GATES_SHEET,
    width: 40,
    height: 8,
  });
  const text = frameText(frame);

  assertGrid(frame, 40, 8);
  assert.equal(true, plain(frame[ 1 ] ?? '').includes('mistty-gates'));
  assert.equal(false, text.includes('mistty-decisions'));
  assert.equal(false, text.includes('OpenWiki'));
  assert.equal(false, text.includes('shown at'));
  assert.equal(false, text.includes('Installed'));
  assert.equal(true, plain(frame[ 3 ] ?? '').includes('mistty-gates'));
  assert.equal('', plain(frame[ 4 ] ?? '').trimEnd());
  assert.equal('     Modes and gates for Vibe:', plain(frame[ 5 ] ?? '').trimEnd());
  assert.equal(true, plain(frame[ 6 ] ?? '').trimEnd().endsWith('…'));
  assert.equal(true, plain(frame[ 0 ] ?? '').endsWith('mistty-gates'));
  assertHint(frame[ 7 ] ?? '', 'esc closes   space toggles   i installs');
});

test('the sheet window clips at the top of the list', () => {
  const frame = sheetFrame({
    rows: ROWS,
    cursor: 0,
    selected: new Set(),
    installed: new Set(),
    fullCount: ROWS.length,
    sheet: GATES_SHEET,
    width: 80,
    height: 24,
  });

  assertGrid(frame, 80, 24);
  assert.equal('', plain(frame[ 1 ] ?? '').trimEnd());
  assert.equal(true, plain(frame[ 2 ] ?? '').includes('mistty-checks'));
  assert.equal('>', plain(frame[ 2 ] ?? '')[ 1 ]);
  assert.equal(true, plain(frame[ 3 ] ?? '').includes('mistty-decisions'));
  assert.equal('', plain(frame[ 4 ] ?? '').trimEnd());
  assert.equal('-'.repeat(80), plain(frame[ 5 ] ?? '').trimEnd());
  assert.equal(true, plain(frame[ 0 ] ?? '').endsWith('mistty-checks'));
});

test('the language step is two rows under the title', () => {
  const frame = languageFrame({ cards: CARDS, active: 0, width: 80, height: 24 });

  assertGrid(frame, 80, 24);
  const text = frameText(frame);
  assert.equal('', plain(frame[ 1 ] ?? '').trimEnd());
  const python = plain(frame[ 2 ] ?? '');
  const javascript = plain(frame.find(line => plain(line).includes('JavaScript')) ?? '');

  assert.equal(true, plain(frame[ 0 ] ?? '').endsWith('Language'));
  assert.equal(true, python.includes('Python'));
  assert.equal('>', python[ 1 ]);
  assert.equal('●', python[ 3 ]);
  assert.equal(false, javascript.includes('●'));
  assert.equal(true, text.includes('12 of 12 · stdlib hooks'));
  assert.equal(true, text.includes('9 of 12 · node tests'));
  assertHint(frame[ 23 ] ?? '', 'up/down chooses   enter continues   esc back');
  assert.equal(false, text.includes('╭'));
  assert.equal(false, frameText(frame.slice(1)).includes('mistty-'));
});

test('the review step names the picks and what stays off', () => {
  const frame = reviewFrame({
    names: [ 'mistty-memory', 'mistty-style' ],
    heldBack: 10,
    destination: '~/.vibe/plugins',
    note: '',
    width: 80,
    height: 24,
  });

  assertGrid(frame, 80, 24);
  const text = frameText(frame);

  assert.equal(true, plain(frame[ 0 ] ?? '').endsWith('Review'));
  assert.equal('', plain(frame[ 1 ] ?? '').trimEnd());
  assert.equal(true, plain(frame[ 2 ] ?? '').includes('mistty-memory'));
  assert.equal('●', plain(frame[ 2 ] ?? '')[ 3 ]);
  const into = frame.findIndex(line => plain(line).includes('Into ~/.vibe/plugins'));

  assert.equal('', plain(frame[ into - 1 ] ?? '').trimEnd());
  assert.equal(true, text.includes('Into ~/.vibe/plugins'));
  assert.equal(true, text.includes('mistty-style'));
  assert.equal(true, text.includes('10 plugins stay off.'));
  assertHint(frame[ 23 ] ?? '', 'enter installs   esc back');
  assert.equal(false, text.includes('mistty-checks'));
  assert.equal(false, text.includes('╭'));
});

test('the install step shows the spinner in the mark column', () => {
  const frame = installFrame({
    names: [ 'mistty-memory', 'mistty-style' ],
    active: 1,
    processed: 1,
    failed: new Set([ 'mistty-memory' ]),
    spin: '⠋',
    width: 80,
    height: 24,
  });

  assertGrid(frame, 80, 24);
  const text = frameText(frame);
  const memory = plain(frame.find(line => plain(line).includes('mistty-memory')) ?? '');
  const style = plain(frame.find(line => plain(line).includes('mistty-style')) ?? '');

  assert.equal('!', memory[ 3 ]);
  assert.equal('⠋', style[ 3 ]);
  assert.equal(true, text.includes('1 of 2'));
  assert.equal(false, text.includes('░'));
  assertHint(frame[ 23 ] ?? '', 'esc cancels the remaining plugins');
});

test('the done screen leads with the session line', () => {
  const frame = doneFrame({
    names: [ 'mistty-memory', 'mistty-style' ],
    destination: '~/.vibe/plugins',
    width: 80,
    height: 24,
  });

  assertGrid(frame, 80, 24);
  const text = frameText(frame);
  const memory = plain(frame.find(line => plain(line).includes('mistty-memory')) ?? '');

  assert.equal(true, plain(frame[ 0 ] ?? '').endsWith('Done'));
  assert.equal('', plain(frame[ 1 ] ?? '').trimEnd());
  assert.equal(true, plain(frame[ 2 ] ?? '').includes(LOAD_THEM));
  assert.equal('✓', memory[ 3 ]);
  assert.equal(true, text.includes('mistty-style'));
  assert.equal(true, text.includes('Into ~/.vibe/plugins'));
  assertHint(frame[ 23 ] ?? '', 'enter closes');
  assert.equal(false, text.includes('⟨'));
});
