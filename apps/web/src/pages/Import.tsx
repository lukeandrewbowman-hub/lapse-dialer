import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useMemo, useRef, useState, type DragEvent } from 'react';
import {
  cleanRows, formatPhone, guessCarrier, IMPORT_FIELD_KEYS, IMPORT_FIELDS, matchColumns,
  type ImportBody, type ImportField, type ImportResult, type Mapping, type MatchBody, type MatchResult, type SavedMapping, type Table,
} from '@npd/shared';
import { useTitle } from '../layout/AppLayout';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { shortDate } from '../lib/format';
import { foldersQuery } from '../lib/queries';
import { readSpreadsheet } from '../lib/spreadsheet';

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const shown = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();
const campaignName = (carrier: string, file: string) =>
  `${carrier || file.replace(/\.[^.]+$/, '').slice(0, 40)} – ${new Date().toLocaleDateString([], { month: 'short', day: 'numeric' })}`;

interface Upload {
  file: string;
  table: Table;
}

export function ImportPage() {
  useTitle('Import a file');
  const toast = useToast();
  const client = useQueryClient();
  const navigate = useNavigate();
  const folders = useQuery(foldersQuery).data ?? [];
  const [upload, setUpload] = useState<Upload | null>(null);
  const [mapping, setMapping] = useState<Mapping>({});
  const [byAi, setByAi] = useState<ImportField[]>([]);
  const [hint, setHint] = useState('');
  const [name, setName] = useState('');
  const [carrier, setCarrier] = useState('');
  const [folder, setFolder] = useState('');
  const [skipPaidUp, setSkipPaidUp] = useState(true);
  const current = useRef<Upload | null>(null);

  const result = useMemo(() => (upload ? cleanRows(upload.table, mapping, { today: today(), skipPaidUp }) : null), [upload, mapping, skipPaidUp]);

  function nameIt(value: string, file: string) {
    setCarrier(value);
    setFolder(value);
    setName(campaignName(value, file));
  }

  async function open(file: File | undefined) {
    if (!file) return;
    setHint(`Reading ${file.name}…`);
    try {
      const table = await readSpreadsheet(await file.arrayBuffer());
      if (!table) throw new Error("Couldn't find a header row with a name or phone column in that file.");
      if (!table.body.length) throw new Error('That file has headers but no rows.');
      const next = (current.current = { file: file.name, table });
      const saved = await api<SavedMapping | { mapping: null }>('/import/saved-mapping', { method: 'POST', body: { heads: table.heads } });
      const matched = saved.mapping ?? matchColumns(table);
      setByAi([]);
      setMapping(matched);
      nameIt((saved.mapping && saved.carrier) || guessCarrier(file.name), file.name);
      setUpload(next);
      setHint(saved.mapping ? 'Columns remembered from last time' : '');
      if (!saved.mapping) await askClaude(next, matched);
    } catch (e) {
      setHint('');
      toast((e as Error).message);
    }
  }

  /** Columns our rules couldn't place. */
  async function askClaude(u: Upload, matched: Mapping) {
    const hasName = matched.name !== undefined || matched.first !== undefined;
    const missing = IMPORT_FIELD_KEYS.filter((k) => matched[k] === undefined && !(hasName && (k === 'name' || k === 'first' || k === 'last')));
    const used = new Set(Object.values(matched));
    const columns = u.table.heads
      .map((head, index) => ({ index, head, samples: u.table.body.slice(0, 4).map((r) => shown(r[index]).slice(0, 40)).filter(Boolean) }))
      .filter((c) => !used.has(c.index) && c.samples.length)
      .slice(0, 100);
    if (!missing.length || !columns.length) return;
    setHint('Checking the remaining columns…');
    const answer = await api<MatchResult>('/import/match', { method: 'POST', body: { fileName: u.file, missing, columns } satisfies MatchBody }).catch(() => null);
    if (current.current !== u) return;
    setHint('');
    if (!answer || answer.off) return;
    setMapping((now) => {
      const taken = new Set(Object.values(now));
      const extra = Object.entries(answer.mapping).filter(([k, i]) => now[k as ImportField] === undefined && !taken.has(i));
      return { ...now, ...Object.fromEntries(extra) };
    });
    setByAi(Object.keys(answer.mapping) as ImportField[]);
    if (answer.carrier && !guessCarrier(u.file)) nameIt(answer.carrier, u.file);
  }

  function choose(key: ImportField, column: number) {
    const next = Object.fromEntries(Object.entries(mapping).filter(([k, i]) => k !== key && i !== column)) as Mapping;
    if (column >= 0) next[key] = column;
    setMapping(next);
    setByAi(byAi.filter((k) => k !== key));
  }

  const save = useMutation({
    mutationFn: () => api<ImportResult>('/import', {
      method: 'POST',
      body: {
        name, carrier: carrier || null, folder: folder || null, fileName: upload!.file,
        rowsIn: upload!.table.body.length, heads: upload!.table.heads, mapping, rows: result!.rows,
      } satisfies ImportBody,
    }),
    onSuccess: (r) => {
      for (const key of ['campaigns', 'folders', 'client']) void client.invalidateQueries({ queryKey: [key] });
      toast(`Imported ${r.clients.toLocaleString()} clients`);
      void navigate({ to: '/campaigns/$id', params: { id: r.campaignId } });
    },
    onError: (e) => toast(e.message),
  });

  if (!upload || !result) {
    const drop = (e: DragEvent) => {
      e.preventDefault();
      void open(e.dataTransfer.files[0]);
    };
    return (
      <label onDragOver={(e) => e.preventDefault()} onDrop={drop}
        className="card flex h-full cursor-pointer flex-col items-center justify-center gap-2 border-2 border-dashed border-[#c5d3e4] bg-white text-center hover:border-navy">
        <input type="file" className="sr-only" aria-label="Carrier file" accept=".csv,.xlsx,.xls,.xlsm,.txt" onChange={(e) => open(e.target.files?.[0])} />
        <b className="text-[15px]">{hint || 'Drop the carrier file here, or click to choose'}</b>
        <span className="text-ink-2">Excel or CSV, straight from the carrier's portal</span>
      </label>
    );
  }

  const { heads, body } = upload.table;
  /** The name and folder follow the carrier until someone types their own. */
  function changeCarrier(value: string) {
    if (folder === carrier) setFolder(value);
    if (name === campaignName(carrier, upload!.file)) setName(campaignName(value, upload!.file));
    setCarrier(value);
  }
  const problem = mapping.phone === undefined && mapping.alt === undefined ? 'Pick the phone column.'
    : mapping.name === undefined && mapping.first === undefined && mapping.last === undefined ? 'Pick the name column.'
    : !result.rows.length ? 'No rows left to import.' : !name.trim() ? 'Name the campaign.' : '';
  const small = 'mb-1 block text-[11.5px] text-ink-3';
  const count = (n: number, word: string, plural = `${word}s`) => `${n.toLocaleString()} ${n === 1 ? word : plural}`;
  return (
    <div className="flex h-full min-h-0 flex-col gap-3.5">
      <div className="card grid grid-cols-[1.4fr_1fr_1fr_auto] items-end gap-3 bg-white p-4">
        <label><span className={small}>Campaign name</span><input className="field" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label><span className={small}>Carrier</span><input className="field" value={carrier} onChange={(e) => changeCarrier(e.target.value)} /></label>
        <label><span className={small}>Folder</span><input className="field" list="folders" placeholder="No folder" value={folder} onChange={(e) => setFolder(e.target.value)} /></label>
        <datalist id="folders">{folders.map((f) => <option key={f.id} value={f.name} />)}</datalist>
        <div className="flex gap-2">
          <button className="btn" onClick={() => { current.current = null; setUpload(null); setHint(''); }}>Cancel</button>
          <button className="btn-primary" disabled={!!problem || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Importing…' : `Import ${count(result.clients, 'client')}`}</button>
        </div>
        <div className="col-span-full flex items-center gap-4 text-ink-2">
          <span data-testid="import-summary">
            {count(result.rows.length, 'policy', 'policies')} for {count(result.clients, 'client')}, most urgent first
            {result.noPhone > 0 && ` · ${count(result.noPhone, 'row')} skipped (no phone)`}
          </span>
          {problem ? <b className="text-bad">{problem}</b> : mapping.paidTo === undefined && mapping.lapse === undefined && <b className="text-[#c97a12]">No paid-to or lapse date, so no urgency order.</b>}
          <span className="text-ink-3">{hint}</span>
          {mapping.paidTo !== undefined && (
            <label className="ml-auto flex items-center gap-1.5 whitespace-nowrap"><input type="checkbox" checked={skipPaidUp} onChange={(e) => setSkipPaidUp(e.target.checked)} />Leave out paid-up policies ({result.paidUp})</label>
          )}
        </div>
      </div>
      <div className="card grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-x-4 gap-y-2.5 bg-white p-4">
        {IMPORT_FIELD_KEYS.map((key) => {
          const column = mapping[key] ?? -1;
          const sample = column < 0 ? '' : shown(body.find((r) => shown(r[column]))?.[column]);
          return (
            <label key={key} className="min-w-0">
              <span className="mb-1 flex gap-2 text-[11.5px] text-ink-3">
                <span className="whitespace-nowrap">{IMPORT_FIELDS[key].label}</span>
                {byAi.includes(key) && column >= 0 && <b className="text-[#0f56a8]">AI</b>}
                <span className="ml-auto truncate font-mono">{sample}</span>
              </span>
              <select className={`field h-8 px-2 ${column < 0 ? 'text-ink-3' : ''}`} aria-label={IMPORT_FIELDS[key].label} value={column} onChange={(e) => choose(key, Number(e.target.value))}>
                <option value={-1}>Not in this file</option>
                {heads.map((h, i) => <option key={i} value={i}>{h}</option>)}
              </select>
            </label>
          );
        })}
      </div>
      <div className="card min-h-[120px] flex-1 overflow-auto bg-white">
        <table className="w-full text-left">
          <thead className="sticky top-0 bg-white text-[11.5px] text-ink-3 shadow-[0_1px_0_var(--color-line)]">
            <tr>{['Client', 'Phone', 'Product', 'Paid to', 'Lapses', 'Premium', 'State'].map((h) => <th key={h} className="h-9 px-4 font-normal">{h}</th>)}</tr>
          </thead>
          <tbody>
            {result.rows.slice(0, 50).map((r, i) => (
              <tr key={i} className="border-b border-[#e9eef5]">
                <td className="px-4 py-2 font-medium">{[r.firstName, r.lastName].filter(Boolean).join(' ')}</td><td className="px-4 font-mono whitespace-nowrap">{formatPhone(r.phone)}</td>
                <td className="px-4">{r.product}</td><td className="px-4 whitespace-nowrap">{r.paidTo && shortDate(r.paidTo)}</td><td className="px-4 whitespace-nowrap">{r.lapseDate && shortDate(r.lapseDate)}</td>
                <td className="px-4 font-mono">{r.premium}</td><td className="px-4">{r.state}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
