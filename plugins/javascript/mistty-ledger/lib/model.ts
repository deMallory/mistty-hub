/**
 * The ledger model call: one OpenAI-compatible chat completion, and the
 * fallback rule around it. The endpoint comes from plugin config (or
 * MISTTY_LEDGER_URL); nothing here knows a host. Any failure throws, and the
 * caller treats it as "no entry", never as a broken turn.
 */

import type { CompleteFn, LedgerConfig } from '../types/ledger.ts';
import { pyDecode, pyDumps } from '../utils/py.ts';

const MS_PER_S = 1000;

/** An HTTP error reply: the endpoint answered, so it never falls back. */
export class HttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`ledger endpoint replied ${status}`);
    this.status = status;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/** One chat completion request's endpoint, model, prompt, bound and key. */
interface ChatRequest {
  url: string;
  model: string;
  prompt: string;
  timeoutS: number;
  apiKey?: string | null;
}

/** One non-streaming chat completion against the configured endpoint. */
export const chatComplete = async ({ url, model, prompt, timeoutS, apiKey = null }: ChatRequest): Promise<string> => {
  const body = pyDumps({ model, messages: [ { role: 'user', content: prompt } ], temperature: 0 });
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };

  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body,
    signal: AbortSignal.timeout(timeoutS * MS_PER_S),
  });

  if (!response.ok) {
    // Drain the body so the socket closes, then report the status.
    await response.arrayBuffer().catch(() => undefined);
    throw new HttpError(response.status);
  }

  const payload: unknown = JSON.parse(pyDecode(new Uint8Array(await response.arrayBuffer())));

  if (!isRecord(payload)) {
    throw new TypeError('ledger endpoint returned no object');
  }

  const choices = payload.choices;

  if (!Array.isArray(choices) || 0 === choices.length) {
    throw new TypeError('ledger endpoint returned no choices');
  }

  const first: unknown = choices[0];

  if (!isRecord(first)) {
    throw new TypeError('ledger endpoint returned a bad choice');
  }

  const message = 'message' in first ? first.message : {};

  if (!isRecord(message)) {
    throw new TypeError('ledger endpoint returned a bad message');
  }

  return 'string' === typeof message.content ? message.content : '';
};

/**
 * True when the endpoint did not answer: the connection failed or the call
 * timed out. An HTTP error reply or a bad body is an answer.
 */
export const isSilent = (error: unknown): boolean => {
  if (error instanceof HttpError) {
    return false;
  }

  if (error instanceof DOMException) {
    return 'TimeoutError' === error.name || 'AbortError' === error.name;
  }

  // fetch rejects with this exact TypeError when the network layer fails.
  return error instanceof TypeError && 'fetch failed' === error.message;
};

/**
 * The model call the engine is handed: the configured endpoint, and the
 * fallback endpoint only when the first one is silent. Each endpoint's key is
 * read from its named variable at call time, through readKey, and only ever
 * sent to its own url.
 */
export const completeFor = (config: LedgerConfig, readKey: (name: string | null) => string | null): CompleteFn =>
  async prompt => {
    try {
      return await chatComplete({
        url: config.url,
        model: config.model,
        prompt,
        timeoutS: config.requestTimeoutS,
        apiKey: readKey(config.apiKeyEnvVar),
      });
    } catch (error) {
      // An error reply is an answer: only a silent endpoint falls back.
      if (null === config.fallback || !isSilent(error)) {
        throw error;
      }
    }

    const { url, model, apiKeyEnvVar } = config.fallback;

    return chatComplete({
      url,
      model,
      prompt,
      timeoutS: config.requestTimeoutS,
      apiKey: readKey(apiKeyEnvVar),
    });
  };
