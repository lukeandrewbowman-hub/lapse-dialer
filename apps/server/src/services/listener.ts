import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import type { Env } from '../env';

export interface Listener {
  /** Which of these outcomes a recorded call had, counting from 1; 0 when the agent should decide. Nothing said is stored. */
  outcome(recording: Blob, choices: string[]): Promise<number>;
}

const answer = z.object({ choice: z.number() });

/** Null until both the Deepgram and the Claude key are set. */
export function createListener(env: Env): Listener | null {
  const { DEEPGRAM_API_KEY: key, ANTHROPIC_API_KEY: apiKey } = env;
  if (!key || !apiKey) return null;
  const client = new Anthropic({ apiKey, timeout: 20_000, maxRetries: 1 });

  async function transcribe(recording: Blob) {
    const response = await fetch('https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&mip_opt_out=true', {
      method: 'POST',
      headers: { authorization: `Token ${key}`, 'content-type': recording.type || 'audio/mpeg' },
      body: recording,
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Deepgram answered ${response.status}`);
    const data = (await response.json()) as { results?: { channels?: { alternatives?: { transcript?: string }[] }[] } };
    return (data.results?.channels ?? []).map((c) => c.alternatives?.[0]?.transcript ?? '').join('\n').trim();
  }

  return {
    async outcome(recording, choices) {
      const said = await transcribe(recording);
      const { parsed_output, stop_reason } = await client.messages.parse({
        model: 'claude-haiku-5-5',
        max_tokens: 8000,
        output_config: { effort: 'low', format: zodOutputFormat(answer) },
        messages: [{
          role: 'user',
          content: 'An insurance agent called a client about a missed payment. Which outcome did the call have?\n\n' +
            `OUTCOMES\n${choices.map((name, i) => `${i + 1}. ${name}`).join('\n')}\n\n` +
            `AUTOMATIC TRANSCRIPT (both sides, may contain mistakes)\n${JSON.stringify(said || '(nobody spoke)')}\n\n` +
            'An agent leaving a message is a voicemail. A greeting without a message, a full mailbox, call screening or silence is no answer. ' +
            'A recording saying the number is invalid or disconnected is not in service. "Do not call" is only for a person who asks not to be called again.\n' +
            'Give the number as "choice". Give 0 if a person wants to be called back later, or if you are not confident.',
        }],
      });
      if (!parsed_output) throw new Error(`Claude gave no answer (${stop_reason})`);
      return parsed_output.choice;
    },
  };
}