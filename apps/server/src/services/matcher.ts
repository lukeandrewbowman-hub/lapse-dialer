import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { IMPORT_FIELD_KEYS, IMPORT_FIELDS, isSensitive, type ImportField, type MatchBody } from '@npd/shared';
import type { Env } from '../env';
import type { Wanted } from './people';
import type { Person } from './tld';

export interface Match {
  field: ImportField;
  column: number;
}
/** Claude's part in reading carrier files. */
export interface Matcher {
  /** Matches the columns our rules couldn't, from headers and a few sample values. */
  columns(body: MatchBody): Promise<{ matches: Match[]; carrier: string }>;
  /** Which of these people the client is, counting from 1; 0 for none. */
  person(wanted: Wanted, options: Person[]): Promise<number>;
}

const columnsAnswer = z.object({
  matches: z.array(z.object({ field: z.enum(IMPORT_FIELD_KEYS), column: z.number() })),
  carrier: z.string(),
});
const personAnswer = z.object({ choice: z.number() });

/** Null when there is no Claude key. */
export function createMatcher(env: Env): Matcher | null {
  if (!env.ANTHROPIC_API_KEY) return null;
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: 20_000, maxRetries: 1 });
  const ask = (content: string) => ({ model: 'claude-haiku-5-5', max_tokens: 8000, messages: [{ role: 'user' as const, content }] });
  const answered = <T>({ parsed_output, stop_reason }: { parsed_output: T | null; stop_reason: string | null }): T => {
    if (!parsed_output) throw new Error(`Claude gave no answer (${stop_reason})`);
    return parsed_output;
  };
  return {
    columns: async ({ fileName, missing, columns }) => answered(await client.messages.parse({
      output_config: { effort: 'low', format: zodOutputFormat(columnsAnswer) },
      ...ask(`A life and health insurance agency exported a client list or commission statement from a carrier portal. File: ${JSON.stringify(fileName)}\n\n` +
        'Match each field to the number of the one column that holds it. Judge by the sample values as well as the header. Leave out fields that no column holds.\n\n' +
        `FIELDS\n${missing.map((key) => `- ${key}: ${IMPORT_FIELDS[key].about}`).join('\n')}\n\n` +
        `COLUMNS (number, header, samples)\n${columns.filter((c) => !isSensitive(c.head)).map((c) => `${c.index}. ${JSON.stringify(c.head)} ${JSON.stringify(c.samples)}`).join('\n')}\n\n` +
        'For "carrier", give the insurance company\'s name if the file shows it, otherwise an empty string. Continental Life (CLI), American Continental (ACI) and Accendo are Aetna.'),
    })),
    person: async (wanted, options) => answered(await client.messages.parse({
      output_config: { effort: 'low', format: zodOutputFormat(personAnswer) },
      ...ask('An insurance agency needs the phone number of a client named in a carrier file. Which person in its CRM is that client?\n\n' +
        `CLIENT\n${JSON.stringify(wanted)}\n\n` +
        `PEOPLE IN THE CRM\n${options.map((p, i) => `${i + 1}. ${JSON.stringify({ name: p.name, state: p.state, policies: p.policies.slice(0, 5) })}`).join('\n')}\n\n` +
        'Middle initials, nicknames and small spelling differences are normal. The state and the policies they bought help tell people apart. ' +
        'Give the number as "choice". If you are not confident, give 0: calling the wrong person would reveal a client\'s private details.'),
    })).choice,
  };
}
