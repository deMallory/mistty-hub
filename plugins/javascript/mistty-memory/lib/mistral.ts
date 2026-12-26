/**
 * The Stage 2 Mistral client foundation. Node builtins only. The TypeScript
 * twin of plugins/python/mistty-memory/lib/mistral.py: same config keys, same
 * request hash, same cache files, same secret-free model_call rows.
 *
 * callMistral never raises to its caller. A missing key, a reached daily
 * budget, a transport failure or a bad response logs one model_call row and
 * returns null. A successful value is cached under
 * <root>/cache/mistral/<request hash>.json (directory 0700, file 0600,
 * atomic replace through a temp file), and a cache hit answers without a
 * key, a budget check or the network. No prompt text, messages, schema,
 * response content, API key or Authorization header reaches a measure row, a
 * cache file name or stderr. Tests inject the transport, so no test needs the
 * network; the default transport is fetch with an abort timeout.
 *
 * Stage 3D adds callMistralBatch: upload JSONL to /files, create /batch, poll
 * the batch job and download its output file, with the same cache, budget,
 * strict schema and secret-free model_call rows. Batch calls cost half the
 * chat completions rate and never retry a failed step.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, modelFor, mistralApiKey, type MemoryConfig } from './config.ts';
import { readMeasures, recordModelCall, type ModelCallDetails } from './measures.ts';
import { today } from './memory-store.ts';

/** The JSON type names the schema subset accepts. */
const TYPE_NAMES = new Set([ 'object', 'array', 'string', 'number', 'integer', 'boolean', 'null' ]);

/** The HTTP statuses worth another attempt, beside timeouts and network errors. */
const RETRYABLE_STATUSES = new Set([ 408, 429 ]);

/** One transport call: the URL, headers, body and timeout it received. */
export type Transport = (
  url: string,
  headers: Record<string, string>,
  body: string,
  timeoutSeconds: number,
) => Promise<{ status: number; body: string }>;

/** One batch API transport call: method, URL, headers, body and timeout. */
export type BatchTransport = (
  method: string,
  url: string,
  headers: Record<string, string>,
  body: string,
  timeoutSeconds: number,
) => Promise<{ status: number; body: string }>;

/** The retry backoff sleeper: seconds, not milliseconds. */
export type Sleep = (seconds: number) => Promise<void>;

/** The batch polling limits and price factor, shared with the Python twin. */
const BATCH_POLL_INTERVAL_SECONDS = 5.0;
const BATCH_MAX_POLLS = 360;
const BATCH_COST_FACTOR = 0.5;
const BATCH_BOUNDARY = '----mistty-memory-batch';
const BATCH_ENDPOINT = '/v1/chat/completions';
const BATCH_CUSTOM_ID = 'request_0';
const BATCH_TERMINAL = new Set([ 'SUCCESS', 'FAILED', 'CANCELLED', 'TIMEOUT_EXCEEDED', 'TIMED_OUT', 'EXPIRED' ]);

/** The options of one callMistralBatch call. */
export interface CallMistralBatchOptions {
  cwd: string;
  sessionId: unknown;
  task: string;
  promptVersion: string;
  messages: unknown;
  schema: unknown;
  model?: string;
  root: string;
  at?: string;
  batchTransport?: BatchTransport;
  sleep?: Sleep;
}

/** The result of one callMistralBatch call, fail-open on every failure. */
export interface BatchResult {
  value: unknown;
  status: 'ok' | 'error';
  model: string;
  prompt_version: string;
  cost_eur: number;
  latency_ms: number;
  cache_hit: boolean;
  error: string | null;
}

/** The options of one callMistral call. */
export interface CallMistralOptions {
  cwd: string;
  sessionId: unknown;
  task: string;
  promptVersion: string;
  messages: unknown;
  schema: unknown;
  model?: string;
  root: string;
  at?: string;
  transport?: Transport;
  sleep?: Sleep;
}

/** True when the value is a plain JSON object. */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/** True when the value is a non-negative integer; booleans are not integers here. */
const isNonNegInt = (value: unknown): value is number =>
  'number' === typeof value && Number.isInteger(value) && 0 <= value;

/** Canonical JSON: object keys sorted recursively, no spaces, raw UTF-8. */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`;
  }

  if (isRecord(value)) {
    const body = Object.keys(value)
      .sort()
      .map(key => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',');

    return `{${body}}`;
  }

  return JSON.stringify(value) ?? 'null';
};

/** The sha256 hex of the canonical request; both twins hash the same bytes. */
export const requestHash = (model: string, promptVersion: string, messages: unknown, schema: unknown): string =>
  createHash('sha256')
    .update(canonical({ model, prompt_version: promptVersion, messages, schema }), 'utf8')
    .digest('hex');

/** True when the value has the named JSON type; integer excludes booleans. */
const hasType = (value: unknown, name: string): boolean => {
  switch (name) {
  case 'object':
    return isRecord(value);
  case 'array':
    return Array.isArray(value);
  case 'string':
    return 'string' === typeof value;
  case 'number':
    return 'number' === typeof value && Number.isFinite(value);
  case 'integer':
    return 'number' === typeof value && Number.isFinite(value) && Number.isInteger(value);
  case 'boolean':
    return 'boolean' === typeof value;
  case 'null':
    return null === value;
  default:
    return false;
  }
};

/** Exact JSON equality: same type and structure, so true is not 1. */
const jsonEqual = (left: unknown, right: unknown): boolean => {
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right)
      && left.length === right.length
      && left.every((item, index) => jsonEqual(item, right[index]));
  }

  if (isRecord(left) || isRecord(right)) {
    if (!isRecord(left) || !isRecord(right)) {
      return false;
    }

    const leftKeys = Object.keys(left).sort();
    const rightKeys = Object.keys(right).sort();

    return leftKeys.length === rightKeys.length
      && leftKeys.every((key, index) => key === rightKeys[index])
      && leftKeys.every(key => jsonEqual(left[key], right[key]));
  }

  return left === right;
};

/** The type names of a schema type keyword, or null when the shape is invalid. */
const typeNames = (schema: Record<string, unknown>): string[] | null => {
  const type = schema.type;

  if ('string' === typeof type) {
    return TYPE_NAMES.has(type) ? [ type ] : null;
  }

  if (Array.isArray(type) && 0 < type.length && type.every(name => 'string' === typeof name && TYPE_NAMES.has(name))) {
    return type;
  }

  return null;
};

/** True when the schema tree itself is well formed; unknown keywords are ignored. */
const validShape = (schema: unknown): boolean => {
  if (!isRecord(schema)) {
    return false;
  }

  if ('type' in schema && null === typeNames(schema)) {
    return false;
  }

  if ('enum' in schema && !Array.isArray(schema.enum)) {
    return false;
  }

  if ('properties' in schema) {
    if (!isRecord(schema.properties)) {
      return false;
    }

    for (const sub of Object.values(schema.properties)) {
      if (!validShape(sub)) {
        return false;
      }
    }
  }

  if ('required' in schema) {
    const required = schema.required;

    if (!Array.isArray(required) || !required.every(key => 'string' === typeof key)) {
      return false;
    }
  }

  if ('additionalProperties' in schema && 'boolean' !== typeof schema.additionalProperties) {
    return false;
  }

  if ('items' in schema && !validShape(schema.items)) {
    return false;
  }

  for (const key of [ 'minItems', 'maxItems', 'minLength', 'maxLength' ]) {
    if (key in schema && !isNonNegInt(schema[key])) {
      return false;
    }
  }

  return true;
};

/** True when the value satisfies a schema whose shape is already known good. */
const matches = (value: unknown, schema: Record<string, unknown>): boolean => {
  if ('type' in schema) {
    const names = typeNames(schema) ?? [];

    if (!names.some(name => hasType(value, name))) {
      return false;
    }
  }

  if ('enum' in schema && !(schema.enum as unknown[]).some(option => jsonEqual(value, option))) {
    return false;
  }

  if (isRecord(value)) {
    const properties = isRecord(schema.properties) ? schema.properties : {};

    for (const [ key, sub ] of Object.entries(properties)) {
      if (key in value && !matches(value[key], sub as Record<string, unknown>)) {
        return false;
      }
    }

    if ('required' in schema && !(schema.required as string[]).every(key => key in value)) {
      return false;
    }

    if (false === schema.additionalProperties) {
      for (const key of Object.keys(value)) {
        if (!(key in properties)) {
          return false;
        }
      }
    }
  }

  if (Array.isArray(value)) {
    if ('items' in schema && !value.every(item => matches(item, schema.items as Record<string, unknown>))) {
      return false;
    }

    if ('minItems' in schema && value.length < (schema.minItems as number)) {
      return false;
    }

    if ('maxItems' in schema && value.length > (schema.maxItems as number)) {
      return false;
    }
  }

  if ('string' === typeof value) {
    const length = [ ...value ].length;

    if ('minLength' in schema && length < (schema.minLength as number)) {
      return false;
    }

    if ('maxLength' in schema && length > (schema.maxLength as number)) {
      return false;
    }
  }

  return true;
};

/** True when the value satisfies the schema; an invalid schema shape is false. */
export const validateSchema = (value: unknown, schema: unknown): boolean =>
  validShape(schema) && matches(value, schema as Record<string, unknown>);

/** The default transport: one POST through fetch with an abort timeout. */
const fetchTransport: Transport = async (url, headers, body, timeoutSeconds) => {
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body,
    signal: AbortSignal.timeout(Math.max(1, Math.round(timeoutSeconds * 1000))),
  });

  return { status: response.status, body: await response.text() };
};

/** The default batch transport: a POST or GET through fetch with an abort timeout. */
const fetchBatchTransport: BatchTransport = async (method, url, headers, body, timeoutSeconds) => {
  const response = await fetch(url, {
    method,
    headers,
    body: 'GET' === method ? undefined : body,
    signal: AbortSignal.timeout(Math.max(1, Math.round(timeoutSeconds * 1000))),
  });

  return { status: response.status, body: await response.text() };
};

/** The default backoff sleeper. */
const defaultSleep: Sleep = seconds => new Promise(resolve => setTimeout(resolve, seconds * 1000));

/** The error code for a thrown transport error: timeout or network. */
const transportErrorCode = (error: unknown): string =>
  error instanceof Error && ('TimeoutError' === error.name || 'AbortError' === error.name) ? 'timeout' : 'network';

/** True when the HTTP status is worth another attempt. */
const retryableStatus = (status: number): boolean =>
  RETRYABLE_STATUSES.has(status) || (500 <= status && 599 >= status);

/** Sleep the backoff for a failed attempt index, when the base is nonzero. */
const backoff = async (sleep: Sleep, base: number, attemptIndex: number): Promise<void> => {
  const seconds = base * (2 ** attemptIndex);

  if (0 < seconds) {
    await sleep(seconds);
  }
};

/** A non-negative int token count from the usage block, else 0. */
const tokenCount = (value: unknown): number => (isNonNegInt(value) ? value : 0);

/** The parsed outcome of one 2xx body. */
interface Success {
  value: unknown;
  promptTokens: number;
  completionTokens: number;
  error: string | null;
}

/** The JSON text of a message content string or reasoning content-block list. */
const messageText = (content: unknown): string | null => {
  if ('string' === typeof content) {
    return content;
  }

  if (Array.isArray(content)) {
    const parts: string[] = [];

    for (const item of content) {
      if ('string' === typeof item) {
        parts.push(item);
      } else if (isRecord(item) && 'text' === item.type && 'string' === typeof item.text) {
        parts.push(item.text);
      }
    }

    return parts.join('');
  }

  return null;
};

/** Parse one 2xx body: envelope, content JSON, schema. Parse failures never retry. */
const parseSuccess = (text: string, schema: unknown): Success => {
  const failure = (error: string): Success => ({ value: null, promptTokens: 0, completionTokens: 0, error });
  let outer: unknown;

  try {
    outer = JSON.parse(text);
  } catch {
    return failure('bad_envelope');
  }

  if (!isRecord(outer)) {
    return failure('bad_envelope');
  }

  const choices = outer.choices;

  if (!Array.isArray(choices) || 0 === choices.length) {
    return failure('bad_envelope');
  }

  const first = choices[0];
  const message = isRecord(first) ? first.message : undefined;
  const content = messageText(isRecord(message) ? message.content : undefined);

  if (null === content) {
    return failure('bad_envelope');
  }

  let value: unknown;

  try {
    value = JSON.parse(content);
  } catch {
    return failure('bad_json');
  }

  if (!validateSchema(value, schema)) {
    return failure('schema');
  }

  const usage = isRecord(outer.usage) ? outer.usage : {};

  return {
    value,
    promptTokens: tokenCount(usage.prompt_tokens),
    completionTokens: tokenCount(usage.completion_tokens),
    error: null,
  };
};

/** The euro cost of one call, rounded to 6 decimals; 0 when the model is unpriced. */
const costOf = (
  config: MemoryConfig,
  model: string,
  promptTokens: number,
  completionTokens: number,
  discount = 1,
): number => {
  const price = config.mistral_prices_eur[model];

  if (undefined === price) {
    return 0;
  }

  return Number(((promptTokens * price.input + completionTokens * price.output) * discount / 1_000_000).toFixed(6));
};

/** The cache directory under a memory root. */
const cacheDir = (root: string): string => path.join(root, 'cache', 'mistral');

/** The cache file of one request hash. */
const cachePath = (root: string, hash: string): string => path.join(cacheDir(root), `${hash}.json`);

/** The cached value when the file parses as an object whose value validates. */
const readCache = (root: string, hash: string, schema: unknown): { found: boolean; value: unknown } => {
  let raw: unknown;

  try {
    raw = JSON.parse(fs.readFileSync(cachePath(root, hash), 'utf8'));
  } catch {
    return { found: false, value: null };
  }

  if (!isRecord(raw) || !('value' in raw) || !validateSchema(raw.value, schema)) {
    return { found: false, value: null };
  }

  return { found: true, value: raw.value };
};

/** Write the cache atomically: a temp file in the same directory, then rename. */
const writeCache = (root: string, hash: string, value: unknown): void => {
  const directory = cacheDir(root);
  const file = cachePath(root, hash);
  const temp = path.join(directory, `${hash}.${process.pid}.tmp`);

  try {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.chmodSync(directory, 0o700);
    fs.writeFileSync(temp, JSON.stringify({ value }), { encoding: 'utf8', mode: 0o600 });
    fs.chmodSync(temp, 0o600);
    fs.renameSync(temp, file);
    fs.chmodSync(file, 0o600);
  } catch {
    // A cache write failure never fails the call.
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // The temp file is already gone.
    }
  }
};

/** The summed cost_eur of the model_call rows dated today or `at`, all repos. */
const dailySpend = (root: string, at?: string): number => {
  const date = at || today();
  let sum = 0;

  for (const row of readMeasures(root)) {
    if ('model_call' === row.event && date === row.date && 'number' === typeof row.cost_eur && Number.isFinite(row.cost_eur)) {
      sum += row.cost_eur;
    }
  }

  return sum;
};

/**
 * One Mistral chat call, fail-open: the parsed value, or null after logging
 * one secret-free model_call row. The cache answers before the key and the
 * budget are checked. Retries cover timeouts, network errors, 408, 429 and
 * 5xx; parse and schema failures never retry.
 */
export const callMistral = async (options: CallMistralOptions): Promise<unknown> => {
  try {
    return await call(options);
  } catch {
    // Fail-open: an unexpected internal error still returns null.
    return null;
  }
};

/** The working part of callMistral, under the fail-open wrapper. */
const call = async (options: CallMistralOptions): Promise<unknown> => {
  const { cwd, sessionId, task, promptVersion, messages, schema, root, at } = options;
  const config = loadConfig(root);
  const model = 'string' === typeof options.model && '' !== options.model ? options.model : modelFor(task, root);
  const hash = requestHash(model, promptVersion, messages, schema);
  const transport = options.transport ?? fetchTransport;
  const sleep = options.sleep ?? defaultSleep;
  const started = Date.now();
  const latency = (): number => Math.max(0, Date.now() - started);
  const log = (details: Omit<ModelCallDetails, 'task' | 'model' | 'promptVersion'>): void => {
    try {
      recordModelCall(cwd, sessionId, root, { ...details, task, model, promptVersion, at: details.at ?? at });
    } catch {
      // Logging is fail-open: the call result stands.
    }
  };
  const logError = (error: string, attempts: number): null => {
    log({ status: 'error', error, latencyMs: latency(), attempts, cacheHit: false });

    return null;
  };

  const cached = readCache(root, hash, schema);

  if (cached.found) {
    log({ status: 'ok', latencyMs: 0, promptTokens: 0, completionTokens: 0, costEur: 0, cacheHit: true, attempts: 0 });

    return cached.value;
  }

  const key = mistralApiKey(root);

  if ('' === key) {
    return logError('missing_key', 0);
  }

  if (dailySpend(root, at) >= config.mistral_daily_budget_eur) {
    return logError('budget_exceeded', 0);
  }

  const url = `${config.mistral_base_url.replace(/\/+$/, '')}/chat/completions`;
  const headers = {
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  const body = JSON.stringify({
    model,
    messages,
    max_tokens: config.mistral_max_tokens,
    response_format: { type: 'json_object' },
  });
  const maxAttempts = 1 + config.mistral_max_retries;

  for (let attemptIndex = 0; attemptIndex < maxAttempts; attemptIndex += 1) {
    const attempts = attemptIndex + 1;
    let result: { status: number; body: string };

    try {
      result = await transport(url, headers, body, config.mistral_timeout_seconds);
    } catch (error) {
      if (attempts < maxAttempts) {
        await backoff(sleep, config.mistral_retry_backoff_seconds, attemptIndex);
        continue;
      }

      return logError(transportErrorCode(error), attempts);
    }

    const { status, body: text } = result;

    if (200 <= status && 300 > status) {
      const outcome = parseSuccess(text, schema);

      if (null !== outcome.error) {
        return logError(outcome.error, attempts);
      }

      writeCache(root, hash, outcome.value);
      log({
        status: 'ok',
        latencyMs: latency(),
        promptTokens: outcome.promptTokens,
        completionTokens: outcome.completionTokens,
        costEur: costOf(config, model, outcome.promptTokens, outcome.completionTokens),
        cacheHit: false,
        attempts,
      });

      return outcome.value;
    }

    if (retryableStatus(status) && attempts < maxAttempts) {
      await backoff(sleep, config.mistral_retry_backoff_seconds, attemptIndex);
      continue;
    }

    return logError(`http_${status}`, attempts);
  }

  return null;
};

/** Strict JSON from a batch step, or a marker on bad JSON. */
const decodeBatchJson = (text: string): { ok: boolean; value: unknown } => {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, value: null };
  }
};

/** The chat completion envelope JSON from one batch output line, or null. */
const batchEnvelope = (chosen: Record<string, unknown>): string | null => {
  const response = chosen.response;

  if (isRecord(response)) {
    const statusCode = response.status_code;

    if (undefined !== statusCode && ('number' !== typeof statusCode || !Number.isInteger(statusCode) || 200 > statusCode || 300 <= statusCode)) {
      return null;
    }

    const inner = response.body;

    if (isRecord(inner)) {
      return JSON.stringify(inner);
    }

    if ('string' === typeof inner) {
      return inner;
    }

    return null;
  }

  if ('choices' in chosen) {
    return JSON.stringify(chosen);
  }

  return null;
};

/**
 * One Mistral Batch API call, fail-open: a result object, never a throw. The
 * cache answers before the key and the budget are checked. Upload, create,
 * poll and download failures each log one secret-free model_call error row.
 */
export const callMistralBatch = async (options: CallMistralBatchOptions): Promise<BatchResult> => {
  let fallbackModel = 'string' === typeof options.model ? options.model : '';

  try {
    const config = loadConfig(options.root);
    fallbackModel = 'string' === typeof options.model && '' !== options.model
      ? options.model
      : modelFor(options.task, options.root);

    return await callBatch(options, config, fallbackModel);
  } catch {
    return {
      value: null,
      status: 'error',
      model: fallbackModel,
      prompt_version: options.promptVersion,
      cost_eur: 0,
      latency_ms: 0,
      cache_hit: false,
      error: 'internal',
    };
  }
};

/** The working part of callMistralBatch, under the fail-open wrapper. */
const callBatch = async (
  options: CallMistralBatchOptions,
  config: MemoryConfig,
  model: string,
): Promise<BatchResult> => {
  const { cwd, sessionId, task, promptVersion, messages, schema, root, at } = options;
  const hash = requestHash(model, promptVersion, messages, schema);
  const transport = options.batchTransport ?? fetchBatchTransport;
  const sleep = options.sleep ?? defaultSleep;
  const started = Date.now();
  const latency = (): number => Math.max(0, Date.now() - started);
  const log = (status: string, fields: Partial<ModelCallDetails>): void => {
    try {
      recordModelCall(cwd, sessionId, root, {
        task,
        model,
        promptVersion,
        status,
        latencyMs: fields.latencyMs ?? 0,
        ...fields,
        at: fields.at ?? at,
      });
    } catch {
      // Logging is fail-open: the call result stands.
    }
  };
  const result = (
    value: unknown,
    status: 'ok' | 'error',
    fields: { error?: string | null; cost?: number; cacheHit?: boolean; latencyMs?: number } = {},
  ): BatchResult => ({
    value,
    status,
    model,
    prompt_version: promptVersion,
    cost_eur: fields.cost ?? 0,
    latency_ms: fields.latencyMs ?? latency(),
    cache_hit: fields.cacheHit ?? false,
    error: fields.error ?? null,
  });
  const fail = (code: string, attempts: number): BatchResult => {
    const time = latency();

    log('error', { status: 'error', error: code, latencyMs: time, attempts });

    return result(null, 'error', { error: code, latencyMs: time });
  };

  const cached = readCache(root, hash, schema);

  if (cached.found) {
    log('ok', { status: 'ok', latencyMs: 0, promptTokens: 0, completionTokens: 0, costEur: 0, cacheHit: true, attempts: 0 });

    return result(cached.value, 'ok', { cacheHit: true, latencyMs: 0 });
  }

  const key = mistralApiKey(root);

  if ('' === key) {
    return fail('missing_key', 0);
  }

  if (dailySpend(root, at) >= config.mistral_daily_budget_eur) {
    return fail('budget_exceeded', 0);
  }

  const baseUrl = config.mistral_batch_base_url.replace(/\/+$/, '');
  const timeout = config.mistral_timeout_seconds;
  const step = async (
    method: string,
    url: string,
    headers: Record<string, string>,
    body: string,
  ): Promise<{ payload: string | null; error: string }> => {
    let outcome: { status: number; body: string };

    try {
      outcome = await transport(method, url, headers, body, timeout);
    } catch (error) {
      return { payload: null, error: transportErrorCode(error) };
    }

    if (200 > outcome.status || 300 <= outcome.status) {
      return { payload: null, error: `http_${outcome.status}` };
    }

    return { payload: outcome.body, error: '' };
  };
  const bodyJson = {
    model,
    messages,
    max_tokens: config.mistral_max_tokens,
    response_format: { type: 'json_object' },
  };
  const line = JSON.stringify({ custom_id: BATCH_CUSTOM_ID, body: bodyJson });
  const multipart = [
    `--${BATCH_BOUNDARY}`,
    'Content-Disposition: form-data; name="purpose"',
    '',
    'batch',
    `--${BATCH_BOUNDARY}`,
    'Content-Disposition: form-data; name="file"; filename="batch.jsonl"',
    'Content-Type: application/jsonl',
    '',
    line,
    `--${BATCH_BOUNDARY}--`,
    '',
  ].join('\r\n');
  const uploadedStep = await step('POST', `${baseUrl}/files`, {
    Authorization: `Bearer ${key}`,
    'Content-Type': `multipart/form-data; boundary=${BATCH_BOUNDARY}`,
    Accept: 'application/json',
  }, multipart);

  if ('' !== uploadedStep.error) {
    return fail(uploadedStep.error, 1);
  }

  const uploaded = decodeBatchJson(uploadedStep.payload ?? '');
  const fileId = uploaded.ok && isRecord(uploaded.value) ? uploaded.value.id : undefined;

  if ('string' !== typeof fileId || '' === fileId) {
    return fail('batch_upload', 1);
  }

  const createStep = await step('POST', `${baseUrl}/batch/jobs`, {
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  }, JSON.stringify({ input_files: [ fileId ], endpoint: BATCH_ENDPOINT, model }));

  if ('' !== createStep.error) {
    return fail(createStep.error, 1);
  }

  const created = decodeBatchJson(createStep.payload ?? '');
  const jobValue = created.ok && isRecord(created.value) ? created.value : null;
  const jobId = jobValue ? jobValue.id : undefined;

  if ('string' !== typeof jobId || '' === jobId || !isRecord(jobValue) || 'string' !== typeof jobValue.status) {
    return fail('batch_create', 1);
  }

  let job: Record<string, unknown> = jobValue;
  let polls = 0;

  while (true) {
    let statusName = String(job.status).toUpperCase();

    if (BATCH_TERMINAL.has(statusName)) {
      break;
    }

    if (polls >= BATCH_MAX_POLLS) {
      return fail('batch_timeout', 1);
    }

    polls += 1;
    const polled = await step('GET', `${baseUrl}/batch/jobs/${encodeURIComponent(jobId)}`, {
      Authorization: `Bearer ${key}`,
      Accept: 'application/json',
    }, '');

    if ('' !== polled.error) {
      return fail(polled.error, 1);
    }

    const decoded = decodeBatchJson(polled.payload ?? '');

    if (!decoded.ok || !isRecord(decoded.value) || 'string' !== typeof decoded.value.status) {
      return fail('batch_poll', 1);
    }

    job = decoded.value;
    statusName = String(job.status).toUpperCase();

    if (BATCH_TERMINAL.has(statusName)) {
      break;
    }

    if (polls >= BATCH_MAX_POLLS) {
      return fail('batch_timeout', 1);
    }

    await sleep(BATCH_POLL_INTERVAL_SECONDS);
  }

  if ('SUCCESS' !== String(job.status).toUpperCase()) {
    return fail('batch_failed', 1);
  }

  const outputFile = job.output_file;

  if ('string' !== typeof outputFile || '' === outputFile) {
    return fail('batch_output', 1);
  }

  const outputStep = await step('GET', `${baseUrl}/files/${encodeURIComponent(outputFile)}/content`, {
    Authorization: `Bearer ${key}`,
    Accept: 'application/jsonl',
  }, '');

  if ('' !== outputStep.error) {
    return fail(outputStep.error, 1);
  }

  let chosen: Record<string, unknown> | null = null;

  for (const rawLine of (outputStep.payload ?? '').split('\n')) {
    if ('' === rawLine.trim()) {
      continue;
    }

    const decoded = decodeBatchJson(rawLine);

    if (!decoded.ok || !isRecord(decoded.value)) {
      continue;
    }

    if (BATCH_CUSTOM_ID === decoded.value.custom_id) {
      chosen = decoded.value;
      break;
    }

    if (null === chosen) {
      chosen = decoded.value;
    }
  }

  if (null === chosen) {
    return fail('batch_output', 1);
  }

  const envelope = batchEnvelope(chosen);

  if (null === envelope) {
    return fail('batch_output', 1);
  }

  const reply = parseSuccess(envelope, schema);

  if (null !== reply.error) {
    return fail(reply.error, 1);
  }

  const cost = costOf(config, model, reply.promptTokens, reply.completionTokens, BATCH_COST_FACTOR);

  writeCache(root, hash, reply.value);
  log('ok', {
    status: 'ok',
    latencyMs: latency(),
    promptTokens: reply.promptTokens,
    completionTokens: reply.completionTokens,
    costEur: cost,
    cacheHit: false,
    attempts: 1,
  });

  return result(reply.value, 'ok', { cost });
};
