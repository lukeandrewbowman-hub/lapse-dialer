import { describe, expect, it } from 'vitest';
import { cleanRows, guessCarrier, kindOf, maskNumbers, matchColumns, productLabel, readTable, timeZoneFor, toIsoDate } from './index';

const grid = [
  ['Lapse Pending Report', '', '', '', '', '', '', '', ''],
  [],
  ['Policy Number', 'Insured Name', 'Agent Phone', 'Home Phone', 'Cell Phone', 'Plan Description', 'Paid To Date', 'Modal Premium', 'State', 'Bank Account #'],
  ['A1', 'DIAZ, ROSA', '8005550100', '555-201-0009', '(555) 201-0001', 'Cancer Plan B', '11/15/2026', '$42.10', 'Florida', '123456789'],
  ['A2', 'KEN ITO', '8005550100', '', 5552010002, 'CHASFSL1', 46330, 31, 'TX', ''],
  ['A3', 'No Phone', '8005550100', '', '', 'Dental', '11/01/2026', 20, 'TX', ''],
  ['A4', 'Paid Up', '8005550100', '5552010004', '', 'Dental', '2026-12-31', 20, 'TX', ''],
];
const table = readTable(grid)!;

describe('carrier files', () => {
  it('finds the header row and matches columns, preferring the client cell phone', () => {
    const m = matchColumns(table);
    expect(Object.fromEntries(Object.entries(m).map(([k, i]) => [k, table.heads[i]]))).toEqual({
      name: 'Insured Name', phone: 'Cell Phone', alt: 'Home Phone', product: 'Plan Description', paidTo: 'Paid To Date', premium: 'Modal Premium', state: 'State',
    });
  });
  it('keeps callable, unpaid policies, most urgent first, without bank details', () => {
    const r = cleanRows(table, matchColumns(table), { today: '2026-12-02', skipPaidUp: true });
    expect(r).toMatchObject({ noPhone: 1, paidUp: 1, clients: 2 });
    expect(r.rows.map((x) => [x.firstName, x.lastName, x.phone, x.paidTo, x.state])).toEqual([
      ['Ken', 'Ito', '5552010002', '2026-11-04', 'TX'],
      ['Rosa', 'Diaz', '5552010001', '2026-11-15', 'FL'],
    ]);
    expect(r.rows[1]!.raw).toMatchObject({ 'Policy Number': 'A1' });
    expect(r.rows[1]!.raw).not.toHaveProperty('Bank Account #');
  });
  it('is not fooled by files with no usable header', () => expect(readTable([['a', 'b'], [1, 2]])).toBeNull());
  it('reads the dates carriers write', () => {
    expect(['12/2/26', '20261202', '2026-12-02T00:00:00', 'Dec 2, 2026', '13/45/2026', 'n/a', ''].map(toIsoDate)).toEqual(['2026-12-02', '2026-12-02', '2026-12-02', '2026-12-02', null, null, null]);
  });
  it('guesses the carrier from the file name', () => expect(guessCarrier('aetna_lapse_dec.xlsx')).toBe('Aetna'));
});

describe('names, places and notes', () => {
  it('shows the team name for a product, then its kind, then its code', () => {
    expect(productLabel('aobgfsl1', { AOBGFSL1: 'Final expense' })).toBe('Final expense');
    expect(productLabel('CHASFSL1', {})).toBe('Cancer');
    expect(productLabel('XYZ', {})).toBe('XYZ');
    expect(kindOf('Dental/Vision')).toBe('Dental');
  });
  it('knows split states by zip code', () => {
    expect(timeZoneFor('FL', '33101')).toBe('America/New_York');
    expect(timeZoneFor('Florida', '32501')).toBe('America/Chicago');
    expect(timeZoneFor('', '')).toBeNull();
  });
  it('hides long numbers but not dates or amounts', () => {
    expect(maskNumbers('acct 12345678 rt 1234-5678-9012 ssn 123-45-6789')).toBe('acct ••••5678 rt ••••9012 ssn ••••6789');
    expect(maskNumbers('Paid $1,234.50 on 2026-12-02 10:30, call 201-3344')).toBe('Paid $1,234.50 on 2026-12-02 10:30, call 201-3344');
  });
});
