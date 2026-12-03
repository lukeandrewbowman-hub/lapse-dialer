import { readTable, type Cell, type Table } from '@npd/shared';

/** The table in an Excel or CSV file, from whichever sheet holds the most rows. The reader is only downloaded when needed. */
export async function readSpreadsheet(data: ArrayBuffer): Promise<Table | null> {
  const { read, SSF, utils } = await import('xlsx');
  // `raw` keeps CSV text as typed, so zip codes and phone numbers don't lose digits.
  const book = read(data, { type: 'array', cellNF: true, raw: true });
  const tables = book.SheetNames.map((name) => {
    const sheet = book.Sheets[name]!;
    for (const [at, cell] of Object.entries(sheet)) {
      if (at.startsWith('!') || cell.t !== 'n' || !cell.z || !SSF.is_date(cell.z)) continue;
      // Excel stores dates as day numbers. Written out here, no time zone can shift them.
      const { y, m, d } = SSF.parse_date_code(cell.v);
      sheet[at] = { t: 's', v: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
    }
    return readTable(utils.sheet_to_json<Cell[]>(sheet, { header: 1, raw: true, defval: '' }));
  });
  return tables.filter((t) => t !== null).sort((a, b) => b.body.length - a.body.length)[0] ?? null;
}
