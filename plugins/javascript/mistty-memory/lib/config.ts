/**
 * Mistty memory config: <memory root>/config.json, fail-open to defaults.
 * The TypeScript twin of plugins/python/mistty-memory/lib/config.py.
 *
 *     {"capture_auto_write": true, "mistral_model": "mistral-5-nano"}
 *
 * capture_auto_write defaults to true: the capture hook admits every scored
 * candidate through Store.admit during the soak. Set it to false to keep the
 * legacy log-only behavior, where candidates wait for `accept`.
 *
 * Stage 2 adds the Mistral client settings, including mistral_batch_base_url for the Batch API host. Stage 3 adds capture_classifier,
 * dedup_judge and prose_judge: "off" (default) or "shadow"; curator adds
 * "off" (default), "shadow" or "active". A missing file, bad JSON or a
 * non-object falls back to the defaults, and an invalid typed value falls back
 * on its own while the valid keys still apply. Unknown keys are ignored.
 */

import fs from 'node:fs';
import path from 'node:path';

/** The config file name under the memory root. */
export const CONFIG_FILE = 'config.json';

/** The task names the model map accepts. */
const MODEL_TASKS = [ 'triage', 'capture', 'dedup', 'prose', 'curator' ] as const;

/** The capture classifier modes accepted in config.json. */
const CAPTURE_CLASSIFIER_MODES = new Set([ 'off', 'shadow' ]);

/** The dedup judge modes accepted in config.json. */
const DEDUP_JUDGE_MODES = new Set([ 'off', 'shadow' ]);

/** The prose rule judge modes accepted in config.json. */
const PROSE_JUDGE_MODES = new Set([ 'off', 'shadow' ]);

/** The curator modes accepted in config.json. */
const CURATOR_MODES = new Set([ 'off', 'shadow', 'active' ]);

/** One model price, in euro per token. */
export interface ModelPrice {
  input: number;
  output: number;
}

/** The merged config shape. */
export interface MemoryConfig {
  capture_auto_write: boolean;
  capture_classifier: string;
  dedup_judge: string;
  prose_judge: string;
  curator: string;
  mistral_base_url: string;
  mistral_batch_base_url: string;
  mistral_model: string;
  mistral_models: Record<string, string>;
  mistral_timeout_seconds: number;
  mistral_max_tokens: number;
  mistral_max_retries: number;
  mistral_retry_backoff_seconds: number;
  mistral_daily_budget_eur: number;
  mistral_api_key: string;
  mistral_prices_eur: Record<string, ModelPrice>;
}

/** The Stage 2 defaults. */
export const DEFAULT_CONFIG: MemoryConfig = {
  capture_auto_write: true,
  capture_classifier: 'off',
  dedup_judge: 'off',
  prose_judge: 'off',
  curator: 'off',
  mistral_base_url: 'https://api.eu.mistral.ai/v1',
  mistral_batch_base_url: 'https://api.mistral.ai/v1',
  mistral_model: 'mistral-5-nano',
  mistral_models: {
    triage: 'mistral-5-nano',
    capture: 'ministral-8b-latest',
    dedup: 'ministral-8b-latest',
    prose: 'shieldstral-1-0-3b',
    curator: 'ministral-8b-latest',
  },
  mistral_timeout_seconds: 15.0,
  mistral_max_tokens: 512,
  mistral_max_retries: 2,
  mistral_retry_backoff_seconds: 0.5,
  mistral_daily_budget_eur: 30.0,
  mistral_api_key: '',
  mistral_prices_eur: {
    'mistral-5-nano': { input: 0.105, output: 0.3 },
    'ministral-3b-latest': { input: 0.1, output: 0.1 },
    'ministral-8b-latest': { input: 0.15, output: 0.15 },
    'mistral-5-flash': { input: 0.21, output: 0.6 },
    'shieldstral-1-0-3b': { input: 0.1, output: 0.1 },
  },
};

/** True when the value is a plain JSON object. */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/** True when the value is a non-empty string. */
const isNonEmptyString = (value: unknown): value is string => 'string' === typeof value && '' !== value;

/** True when the value is a finite number; booleans are not numbers here. */
const isNumber = (value: unknown): value is number => 'number' === typeof value && Number.isFinite(value);

/** True when the value is a finite integer; booleans are not integers here. */
const isInteger = (value: unknown): value is number => isNumber(value) && Number.isInteger(value);

/** The config path under a memory root. */
export const configPath = (root: string): string => path.join(root, CONFIG_FILE);

/** A fresh copy of the defaults, so a merge never mutates DEFAULT_CONFIG. */
const defaults = (): MemoryConfig => ({
  ...DEFAULT_CONFIG,
  mistral_models: { ...DEFAULT_CONFIG.mistral_models },
  mistral_prices_eur: Object.fromEntries(
    Object.entries(DEFAULT_CONFIG.mistral_prices_eur).map(([ model, price ]) => [ model, { ...price } ]),
  ),
});

/** The merged config: defaults plus the valid typed keys from config.json. */
export const loadConfig = (root: string): MemoryConfig => {
  const config = defaults();
  let raw: unknown;

  try {
    raw = JSON.parse(fs.readFileSync(configPath(root), 'utf8'));
  } catch {
    return config;
  }

  if (!isRecord(raw)) {
    return config;
  }

  if ('boolean' === typeof raw.capture_auto_write) {
    config.capture_auto_write = raw.capture_auto_write;
  }

  if ('string' === typeof raw.capture_classifier && CAPTURE_CLASSIFIER_MODES.has(raw.capture_classifier)) {
    config.capture_classifier = raw.capture_classifier;
  }

  if ('string' === typeof raw.dedup_judge && DEDUP_JUDGE_MODES.has(raw.dedup_judge)) {
    config.dedup_judge = raw.dedup_judge;
  }

  if ('string' === typeof raw.prose_judge && PROSE_JUDGE_MODES.has(raw.prose_judge)) {
    config.prose_judge = raw.prose_judge;
  }

  if ('string' === typeof raw.curator && CURATOR_MODES.has(raw.curator)) {
    config.curator = raw.curator;
  }

  if (isNonEmptyString(raw.mistral_base_url)) {
    config.mistral_base_url = raw.mistral_base_url;
  }

  if (isNonEmptyString(raw.mistral_batch_base_url)) {
    config.mistral_batch_base_url = raw.mistral_batch_base_url;
  }

  if (isNonEmptyString(raw.mistral_model)) {
    config.mistral_model = raw.mistral_model;
  }

  if (isRecord(raw.mistral_models)) {
    for (const task of MODEL_TASKS) {
      const value = raw.mistral_models[task];

      if (isNonEmptyString(value)) {
        config.mistral_models[task] = value;
      }
    }
  }

  if (isNumber(raw.mistral_timeout_seconds) && 0 < raw.mistral_timeout_seconds) {
    config.mistral_timeout_seconds = raw.mistral_timeout_seconds;
  }

  if (isInteger(raw.mistral_max_tokens) && 1 <= raw.mistral_max_tokens) {
    config.mistral_max_tokens = raw.mistral_max_tokens;
  }

  if (isInteger(raw.mistral_max_retries) && 0 <= raw.mistral_max_retries) {
    config.mistral_max_retries = raw.mistral_max_retries;
  }

  if (isNumber(raw.mistral_retry_backoff_seconds) && 0 <= raw.mistral_retry_backoff_seconds) {
    config.mistral_retry_backoff_seconds = raw.mistral_retry_backoff_seconds;
  }

  if (isNumber(raw.mistral_daily_budget_eur) && 0 <= raw.mistral_daily_budget_eur) {
    config.mistral_daily_budget_eur = raw.mistral_daily_budget_eur;
  }

  if ('string' === typeof raw.mistral_api_key) {
    config.mistral_api_key = raw.mistral_api_key;
  }

  if (isRecord(raw.mistral_prices_eur)) {
    for (const [ model, price ] of Object.entries(raw.mistral_prices_eur)) {
      if (!isRecord(price)) {
        continue;
      }

      const { input, output } = price;

      if (isNumber(input) && 0 <= input && isNumber(output) && 0 <= output) {
        config.mistral_prices_eur[model] = { input, output };
      }
    }
  }

  return config;
};

/** Whether the capture hook auto-writes through Store.admit. */
export const captureAutoWrite = (root: string): boolean => loadConfig(root).capture_auto_write;

/** The capture classifier mode: "off" or "shadow". */
export const captureClassifier = (root: string): string => loadConfig(root).capture_classifier;

/** The dedup judge mode: "off" or "shadow". */
export const dedupJudge = (root: string): string => loadConfig(root).dedup_judge;

/** The prose rule judge mode: "off" or "shadow". */
export const proseJudge = (root: string): string => loadConfig(root).prose_judge;

/** The curator mode: "off", "shadow" or "active". */
export const curator = (root: string): string => loadConfig(root).curator;

/** The model for one task: the task's mapped model, else the default model. */
export const modelFor = (task: string, root: string): string => {
  const config = loadConfig(root);
  const mapped = config.mistral_models[task];

  return isNonEmptyString(mapped) ? mapped : config.mistral_model;
};

/** The API key: the env var when set, else the config value, else empty. */
export const mistralApiKey = (root: string): string => {
  const env = process.env.MISTRAL_API_KEY;

  if ('string' === typeof env && '' !== env.trim()) {
    return env;
  }

  return loadConfig(root).mistral_api_key;
};
