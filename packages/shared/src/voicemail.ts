// Only wording a machine uses. A person may say "he's not available" or "do you want to leave a message?",
// and call screening ("record your name and reason for calling") can still end with a person.
const GREETINGS = [
  /(?<!\b(?:to|can|could|wanna) )\bleave (?:me |us )?(?:a |your )?(?:brief |short |quick |detailed |voice )*(?:message|name)\b/,
  /\b(?:after|at) the (?:tone|beep)\b/,
  /\bforwarded to (?:an? |the )?(?:automat|voice)/,
  /\brecord your (?:voice )?message\b/,
  /\breached the (?:voice ?mail|mailbox)/,
  /\bmail ?box (?:is full|(?:that )?has not been set up)/,
  /\b(?:trying to reach|you are calling|you're calling) is (?:currently )?(?:not available|unavailable)/,
  /\b(?:can't|cannot|unable to|not able to) (?:take|answer|get to) your call\b/,
];

/** Whether these first words of a call are a voicemail greeting. */
export function isVoicemail(said: string): boolean {
  const words = said.toLowerCase().replace(/’/g, "'").replace(/[^a-z']+/g, ' ');
  return GREETINGS.some((g) => g.test(words));
}
