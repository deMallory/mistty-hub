/**
 * pre_agent hook: add the voice rules to the user's message, for the model
 * only. Vibe runs pre_agent once per user message, so the reminder rides
 * each message instead of sitting once in a system prompt that a long
 * session drifts away from. The full rules live in the plugin's `voice`
 * knowledge page.
 */

import { readEvent, writeReply } from '../_shared/vibe-hook.ts';
import { REMINDER } from '../constants/reminder.ts';

/**
 * Reads one event and prints the reminder as additional context. No
 * system_message: the transcript would show a notice on every message.
 */
const main = async (): Promise<void> => {
  await readEvent();
  writeReply({ hook_specific_output: { additional_context: REMINDER } });
};

await main();
