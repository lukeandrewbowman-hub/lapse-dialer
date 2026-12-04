/** US states, and the time zone a client is called in. */
const ZONES: Record<string, string> = {
  'America/New_York': 'CT DC DE FL GA KY MA MD ME MI NC NH NJ NY OH PA RI SC VA VT WV',
  'America/Indiana/Indianapolis': 'IN',
  'America/Chicago': 'AL AR IA IL KS LA MN MO MS ND NE OK SD TN TX WI',
  'America/Denver': 'CO MT NM UT WY',
  'America/Boise': 'ID',
  'America/Phoenix': 'AZ',
  'America/Los_Angeles': 'CA NV OR WA',
  'America/Anchorage': 'AK',
  'Pacific/Honolulu': 'HI',
  'America/Puerto_Rico': 'PR VI',
  'Pacific/Guam': 'GU',
};
const BY_STATE = new Map(Object.entries(ZONES).flatMap(([zone, states]) => states.split(' ').map((s) => [s, zone] as const)));

export const STATES: readonly string[] = [...BY_STATE.keys()].sort();

/** The parts of split states that keep a different time, by the first three digits of the zip code. */
const BY_ZIP = new Map(
  Object.entries({
    'America/Chicago': '324 325 420 421 422 423 424 463 464 476 477',
    'America/New_York': '373 374 376 377 378 379',
    'America/Denver': '577 586 693 798 799 885 979',
    'America/Los_Angeles': '835 838',
  }).flatMap(([zone, prefixes]) => prefixes.split(' ').map((p) => [p, zone] as const)),
);

const NAMES = new Map(
  ('Alabama AL,Alaska AK,Arizona AZ,Arkansas AR,California CA,Colorado CO,Connecticut CT,Delaware DE,District of Columbia DC,Florida FL,Georgia GA,Hawaii HI,' +
    'Idaho ID,Illinois IL,Indiana IN,Iowa IA,Kansas KS,Kentucky KY,Louisiana LA,Maine ME,Maryland MD,Massachusetts MA,Michigan MI,Minnesota MN,Mississippi MS,' +
    'Missouri MO,Montana MT,Nebraska NE,Nevada NV,New Hampshire NH,New Jersey NJ,New Mexico NM,New York NY,North Carolina NC,North Dakota ND,Ohio OH,Oklahoma OK,' +
    'Oregon OR,Pennsylvania PA,Puerto Rico PR,Rhode Island RI,South Carolina SC,South Dakota SD,Tennessee TN,Texas TX,Utah UT,Vermont VT,Virginia VA,' +
    'Washington WA,West Virginia WV,Wisconsin WI,Wyoming WY').split(',').map((x) => [x.slice(0, -3).toLowerCase(), x.slice(-2)] as const),
);

/** "fl" or "Florida" → "FL". Null when it isn't a state. */
export function stateCode(value: unknown): string | null {
  const text = String(value ?? '').trim();
  const code = text.toUpperCase();
  return BY_STATE.has(code) ? code : (NAMES.get(text.toLowerCase()) ?? null);
}

export function timeZoneFor(state: unknown, zip?: unknown): string | null {
  const code = stateCode(state);
  if (!code) return null;
  return BY_ZIP.get(String(zip ?? '').slice(0, 3)) ?? BY_STATE.get(code)!;
}
