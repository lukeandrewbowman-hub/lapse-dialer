import { describe, expect, it } from 'vitest';
import { utils, write } from 'xlsx';
import { readSpreadsheet } from './spreadsheet';

describe('reading carrier files', () => {
  it('reads Excel dates as the day shown in the sheet', async () => {
    const sheet = utils.aoa_to_sheet([['Insured Name', 'Cell Phone', 'Paid To Date'], ['Ken Ito', 5552010002, 46330]]);
    sheet.C2.z = 'm/d/yy';
    const book = utils.book_new(utils.aoa_to_sheet([['Report run by portal']]), 'Cover');
    utils.book_append_sheet(book, sheet, 'Data');
    for (const bookType of ['xlsx', 'xls'] as const) {
      const table = await readSpreadsheet(write(book, { type: 'array', bookType }));
      expect(table).toEqual({ heads: ['Insured Name', 'Cell Phone', 'Paid To Date'], body: [['Ken Ito', 5552010002, '2026-11-04']] });
    }
  });
  it('keeps leading zeros in a CSV', async () => {
    const table = await readSpreadsheet(new TextEncoder().encode('Name,Phone,Zip\n"Diaz, Rosa",5552010001,02139\n').buffer as ArrayBuffer);
    expect(table!.body).toEqual([['Diaz, Rosa', '5552010001', '02139']]);
  });
});
