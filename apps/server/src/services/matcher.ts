import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { IMPORT_FIELD_KEYS, IMPORT_FIELDS, isSensitive, type ImportField, type MatchBody } from '@npd/shared';
import type { Env } from '../env';

export interface Match {
  field: ImportField;
  column: number;
}
/** Matches the columns our rules couldn't, from headers and a few sample values. */
export type Matcher = (body: MatchBody) => Promise<{ matches: Match[]; carrier: string }>;

const answer = z.object({
  matches: z.array(z.object({ field: z.enum(IMPORT_FIELD_KEYS), column: z.number() })),
  carrier: z.string(),
});

/** Null when there is no Claude key. */
export function createMatcher(env: Env): Matcher | null {
  if (!env.ANTHROPIC_API_KEY) return null;
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: 20_000, maxRetries: 1 });
  return async ({ fileName, missing, columns }) => {
    const response = await client.messages.parse({
      model: 'claude-haiku-5-5',
      max_tokens: 8000,
      output_config: { effort: 'low', format: zodOutputFormat(answer) },
      messages: [{
        role: 'user',
        content:
          `A life and health insurance agency exported a client list from a carrier portal. File: ${JSON.stringify(fileName)}\n\n` +
          'Match each field to the number of the one column that holds it. Judge by the sample values as well as the header. Leave out fields that no column holds.\n\n' +
          `FIELDS\n${missing.map((key) => `- ${key}: ${IMPORT_FIELDS[key].about}`).join('\n')}\n\n` +
          `COLUMNS (number, header, samples)\n${columns.filter((c) => !isSensitive(c.head)).map((c) => `${c.index}. ${JSON.stringify(c.head)} ${JSON.stringify(c.samples)}`).join('\n')}\n\n` +
          'For "carrier", give the insurance company\'s name if the file shows it, otherwise an empty string.',
      }],
    });
    if (!response.parsed_output) throw new Error(`Column matching gave no answer (${response.stop_reason})`);
    return response.parsed_output;
  };
}
