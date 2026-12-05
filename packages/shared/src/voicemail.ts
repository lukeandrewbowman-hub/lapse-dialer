/** Who picked up: nobody (a greeting or recording), a call screener with the client behind it, or the client. Empty while unclear. */
export type Heard = 'nobody' | 'screening' | 'person' | '';

// Only wording that leaves no doubt. Everything else is for Claude to judge.
const SCREENING = [
  /\b(?:call screening|screening service|screening (?:this|your|their|his|her) calls?|call ?screen(?:er)?|call assist(?:ant)?|bixby|answering assistant|virtual assistant)\b/,
  /\bsee if (?:this person|they|he|she)(?:'s|'re| is| are)? available\b/,
  // Voicemails ask for a name and number; screeners ask for the name alone, to pass it on.
  /\b(?:say|state|record|tell (?:me|us)) (?:your |the )?(?:full |first )?name(?! (?:and )?(?:your )?(?:phone )?number)\b/,
  /\b(?:stay on the line|i'll let (?:them|him|her) know|i will let (?:them|him|her) know|connect you|get a copy of this (?:conversation|call))\b/,
];
/** Asking who is calling or why, which screeners and greetings both do. Without a message to leave, it is a screener. */
const ASKS = /\b(?:reason (?:for|of) (?:your |the |this )?call(?:ing)?|why (?:you're|you are|are you) calling|who(?:'s| is) calling|what (?:this|it|your call) is (?:about|regarding))\b/;
const MESSAGE = /\b(?:leave|message|tone|beep)\b/;
const NOBODY = [
  /(?<!\b(?:to|can|could|wanna) )\bleave (?:me |us )?(?:a |your )?(?:brief |short |quick |detailed |voice )*message\b/,
  /\b(?:after|at) the (?:tone|beep)\b/,
  /\bforwarded to (?:an? |the )?(?:automat|voice)/,
  /\brecord your (?:voice )?message\b/,
  /\breached the (?:voice ?mail|mailbox)/,
  /\bmail ?box (?:is full|(?:that )?has not been set up)/,
  /\b(?:trying to reach|you are calling|you're calling) is (?:currently )?(?:not available|unavailable)/,
  /\b(?:can't|cannot|unable to|not able to) (?:take|answer|get to) your call\b/,
  /\b(?:call|number) (?:cannot|can't|can not) be completed\b/,
  /\bnumber you (?:have )?(?:dialed|called|are calling|reached|have reached) (?:is|has been) (?:not|no longer|disconnected|changed|temporarily)/,
];

/** A carrier's greeting reads out the number first ("555 201 0001 is not available"). A person or a screener never does (Luke, Dec 5). */
const startsWithNumber = (said: string) => (/^[\s\d().+-]+/.exec(said.replace(/^\W*(?:the )?(?:phone )?number\W*/i, ''))?.[0].replace(/\D/g, '').length ?? 0) >= 7;

/** What the first words of a call say by themselves. */
export function heardIn(said: string): Heard {
  if (startsWithNumber(said)) return 'nobody';
  const words = said.toLowerCase().replace(/’/g, "'").replace(/[^a-z']+/g, ' ');
  if (SCREENING.some((s) => s.test(words))) return 'screening';
  if (ASKS.test(words)) return MESSAGE.test(words) ? '' : 'screening';
  return NOBODY.some((g) => g.test(words)) ? 'nobody' : '';
}
