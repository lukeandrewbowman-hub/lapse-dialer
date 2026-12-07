import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { heardIn, type Heard } from '@npd/shared';
import type { Env } from '../env';

export interface Listener {
  /** Which of these outcomes a recorded call had, counting from 1; 0 when the agent should decide. Nothing said is stored. */
  outcome(recording: Blob, choices: string[]): Promise<number>;
}

/** Turns sound into text. */
export type Transcribe = (sound: Blob) => Promise<string>;

/** Null until the Deepgram key is set. */
export function createTranscriber({ DEEPGRAM_API_KEY: key }: Env): Transcribe | null {
  if (!key) return null;
  return async (sound) => {
    const response = await fetch('https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&mip_opt_out=true', {
      method: 'POST',
      headers: { authorization: `Token ${key}`, 'content-type': sound.type || 'audio/mpeg' },
      body: sound,
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Deepgram answered ${response.status}`);
    const data = (await response.json()) as { results?: { channels?: { alternatives?: { transcript?: string }[] }[] } };
    return (data.results?.channels ?? []).map((c) => c.alternatives?.[0]?.transcript ?? '').join('\n').trim();
  };
}

/** Tells who picked up from the first words of a call. */
export type Judge = (said: string) => Promise<Heard>;

const pickedUp = z.object({ who: z.enum(['nobody', 'screening', 'person', 'unclear']) });

/** Wording that leaves no doubt is settled at once. Without the Claude key, nothing else is. */
export function createJudge({ ANTHROPIC_API_KEY: apiKey }: Env): Judge {
  const client = apiKey ? new Anthropic({ apiKey, timeout: 6000, maxRetries: 0 }) : null;
  return async (said) => {
    const sure = heardIn(said);
    if (sure || !said || !client) return sure;
    const { parsed_output } = await client.messages.parse({
      model: 'claude-haiku-5-5',
      max_tokens: 2000,
      output_config: { effort: 'low', format: zodOutputFormat(pickedUp) },
      messages: [{
        role: 'user',
        content: 'An insurance agent is calling a client. These are the first words heard from the other end, in any language. ' +
          'The transcript is automatic, may contain mistakes, and may stop mid-sentence because the call is still going on.\n\n' +
          `${JSON.stringify(said)}\n\nWho picked up?\n` +
          '- nobody: a voicemail greeting (a personal one too), a full mailbox, or a phone company recording, such as a number not in service or a customer who is unavailable. Anything that starts by reading out a phone number is a greeting.\n' +
          '- screening: an assistant or service (Google Call Screen, Apple, Samsung Bixby, a carrier\'s call filter, an AI receptionist) that asks who is calling or why, ' +
          'to say or record a name, to stay on the line, or to press a key, before it connects the call. The client may be listening. ' +
          'It is screening even when it mentions a tone, a recording or a message.\n' +
          '- person: someone talking live.\n' +
          '- unclear: anything else, including words cut off before it is certain. A bare "Hello?" or a name is unclear, because greetings start like that too. ' +
          'So is being asked for a name and reason, until it is clear whether that is for a message or for screening.\n\n' +
          'Hanging up on a screener loses the client, so answer nobody only when you are certain no screener could say this.',
      }],
    });
    const who = parsed_output?.who ?? 'unclear';
    return who === 'unclear' ? '' : who;
  };
}

const answer = z.object({ choice: z.number() });

/** Null until both the Deepgram and the Claude key are set. */
export function createListener(env: Env): Listener | null {
  const transcribe = createTranscriber(env);
  const apiKey = env.ANTHROPIC_API_KEY;
  if (!transcribe || !apiKey) return null;
  const client = new Anthropic({ apiKey, timeout: 20_000, maxRetries: 1 });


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