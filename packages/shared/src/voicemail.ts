/** Who picked up: nobody (a greeting or recording), a call screener with the client behind it, or the client. Empty while unclear. */
export type Heard = 'nobody' | 'screening' | 'person' | '';

// Only wording that leaves no doubt. Everything else is for Claude to judge.
const SCREENING = [
  /\b(?:call screening|screening service|screening (?:this|your|their|his|her) calls?)\b/,
  /\bsee if (?:this person|they|he|she)(?:'s|'re| is| are)? available\b/,
];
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

/** What the first words of a call say by themselves. */
export function heardIn(said: string): Heard {
  const words = said.toLowerCase().replace(/’/g, "'").replace(/[^a-z']+/g, ' ');
  if (SCREENING.some((s) => s.test(words))) return 'screening';
  return NOBODY.some((g) => g.test(words)) ? 'nobody' : '';
}
