/** Lead vendors who call from these numbers. Their names show instead of whoever the number finds in TLD. */
const VENDORS: Record<string, { name: string; place: string }> = {
  '6692793623': { name: 'Potential Risk', place: 'Campbell, California, US' },
  '9498677612': { name: 'Newport Bch CA', place: 'Newport Beach, California, US' },
};
export const vendorOf = (phone: string) => VENDORS[phone];

/** Agents add Aetna to a client's call. They never transfer anyone there. */
export const AETNA = '8662726630';
