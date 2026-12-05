/**
 * The ledger's own model config, read from <store root>/config.json. The
 * MISTTY_LEDGER_URL value overrides url. No url anywhere means the plugin
 * stays off; no default host is ever assumed. Its `api_key_env_var` names the
 * variable holding the endpoint's bearer key, for a hosted model.
 *
 * The config's `fallback` object names a second endpoint, used only when the
 * first one does not answer: its `url`, its `model` and `api_key_env_var`,
 * the environment variable holding its bearer key. The window stays the
 * first endpoint's.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_MODEL, DEFAULTS } from '../constants/ledger.ts';
import type { Endpoint, LedgerConfig } from '../types/ledger.ts';
import { pyDecode, pyStrip } from '../utils/py.ts';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/** A non-blank string, stripped, else null. */
const text = (value: unknown): string | null => {
  if ('string' !== typeof value) {
    return null;
  }

  const stripped = pyStrip(value);

  return '' === stripped ? null : stripped;
};

/** The tuning value at key, or its default when the config holds no number there. */
const numberAt = (raw: Record<string, unknown>, key: keyof typeof DEFAULTS): number => {
  const value = key in raw ? raw[key] : DEFAULTS[key];

  return 'number' === typeof value ? value : DEFAULTS[key];
};

/** The config's `fallback` endpoint, or null when it names no url or model. */
const fallbackOf = (table: unknown): Endpoint | null => {
  if (!isRecord(table)) {
    return null;
  }

  const url = text(table.url);
  const model = text(table.model);

  if (null === url || null === model) {
    return null;
  }

  return { url, model, apiKeyEnvVar: text(table.api_key_env_var) };
};

/** The config file as an object; a missing, unreadable or non-object file is {}. */
const readRaw = (store: string): Record<string, unknown> => {
  try {
    const loaded: unknown = JSON.parse(pyDecode(readFileSync(join(store, 'config.json'))));

    return isRecord(loaded) ? loaded : {};
  } catch {
    return {};
  }
};

/**
 * The resolved config, or null when no ledger endpoint is configured. The
 * endpoint is the env url, else the config file's url; the model is the
 * config's, else DEFAULT_MODEL, so the env var alone turns the ledger on.
 */
export const loadConfig = (store: string, envUrl: string | undefined): LedgerConfig | null => {
  const raw = readRaw(store);
  const url = text(envUrl) ?? text(raw.url);

  if (null === url) {
    return null;
  }

  return {
    url,
    model: text(raw.model) ?? DEFAULT_MODEL,
    thresholdTokens: Math.trunc(numberAt(raw, 'threshold_tokens')),
    contextWindowFraction: numberAt(raw, 'context_window_fraction'),
    modelContextWindow: Math.trunc(numberAt(raw, 'model_context_window')),
    injectionBudgetChars: Math.trunc(numberAt(raw, 'injection_budget_chars')),
    requestTimeoutS: numberAt(raw, 'request_timeout_s'),
    fallback: fallbackOf(raw.fallback),
    apiKeyEnvVar: text(raw.api_key_env_var),
  };
};
