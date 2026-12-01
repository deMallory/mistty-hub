#!/usr/bin/env node
/**
 * Copies the hub's plugins/ tree into installer/plugins, the folder the
 * published tarball bundles so npx runs outside a clone still find plugins.
 * Same skip rules as src/lib/add.ts: __pycache__, tmp and .DS_Store never
 * travel, and no file ending .pyc does either.
 */

import { cpSync, existsSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const installer = join(dirname(fileURLToPath(import.meta.url)), '..');
const hub = join(installer, '..');
const target = join(installer, 'plugins');

/** The entries the copy never carries, matching lib/add.ts's SKIP set. */
const ignored = (name) => '__pycache__' === name || 'tmp' === name || '.DS_Store' === name || name.endsWith('.pyc');

if (existsSync(target)) {
  rmSync(target, { recursive: true, force: true });
}
cpSync(join(hub, 'plugins'), target, {
  recursive: true,
  filter: path => !ignored(basename(path)),
});
console.log(`${target}: synced from ${join(hub, 'plugins')}`);
