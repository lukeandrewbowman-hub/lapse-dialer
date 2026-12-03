import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState, type DragEvent } from 'react';
import {
  byUrgency, cleanRows, guessCarrier, IMPORT_FIELD_KEYS, matchColumns,
  type FindPhonesBody, type FindPhonesResult, type ImportBody, type ImportResult, type ImportRow, type Mapping, type MatchBody, type MatchResult, type Table,
} from '@npd/shared';
import { Icon } from '../components/Icon';
import { useTitle } from '../layout/AppLayout';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { readSpreadsheet } from '../lib/spreadsheet';

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const shown = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();
const nameOf = (r: ImportRow) => [r.firstName, r.lastName].filter(Boolean).join(' ');

/** Our rules place the columns they know; Claude places the rest. */
async function readColumns(fileName: string, table: Table): Promise<{ mapping: Mapping; carrier: string }> {
  const mapping = matchColumns(table);
  const carrier = guessCarrier(fileName);
  const hasName = mapping.name !== undefined || mapping.first !== undefined;
  const missing = IMPORT_FIELD_KEYS.filter((k) => mapping[k] === undefined && !(hasName && (k === 'name' || k === 'first' || k === 'last')));
  const used = new Set(Object.values(mapping));
  const columns = table.heads
    .map((head, index) => ({ index, head, samples: table.body.slice(0, 50).map((r) => shown(r[index]).slice(0, 40)).filter(Boolean).slice(0, 4) }))
    .filter((c) => !used.has(c.index) && c.samples.length)
    .slice(0, 100);
  if (!missing.length || !columns.length) return { mapping, carrier };
  const answer = await api<MatchResult>('/import/match', { method: 'POST', body: { fileName, missing, columns } satisfies MatchBody }).catch(() => null);
  if (!answer || answer.off) return { mapping, carrier };
  return { mapping: { ...answer.mapping, ...mapping }, carrier: carrier || answer.carrier || '' };
}

/** Looks up clients in TLD a few at a time. Those found get their phone number; the rest are returned by name. */
async function findPhones(rows: ImportRow[], say: (step: string) => void) {
  const found: ImportRow[] = [];
  const missing = new Set<string>();
  for (let i = 0; i < rows.length; i += 5) {
    say(`Finding phone numbers in TLD: ${i} of ${rows.length}…`);
    const part = rows.slice(i, i + 5);
    const people = part.map((r) => ({ name: nameOf(r), state: r.state, product: r.product }));
    const answer = await api<FindPhonesResult>('/import/phones', { method: 'POST', body: { people } satisfies FindPhonesBody });
    if (answer.off) return { off: true, found, missing: rows.map(nameOf) };
    part.forEach((r, n) => {
      const phone = answer.phones[n];
      if (phone) found.push({ ...r, phone });
      else missing.add(nameOf(r));
    });
  }
  return { off: false, found, missing: [...missing] };
}

async function importFile(file: File, say: (step: string) => void) {
  say(`Reading ${file.name}…`);
  const table = await readSpreadsheet(await file.arrayBuffer());
  if (!table) throw new Error("Couldn't find any column headings in that file.");
  const { mapping, carrier } = await readColumns(file.name, table);
  const { rows, noPhone, paidUp, missed } = cleanRows(table, mapping, today());
  if (!rows.length && !noPhone.length) throw new Error(paidUp ? 'Everyone in that file is paid up.' : "Couldn't find any clients in that file.");
  const { off, found, missing } = await findPhones(noPhone, say);
  const all = [...rows, ...found].sort(byUrgency);
  if (!all.length) throw new Error(off ? "That file has no phone numbers, and TLD isn't connected to look them up." : 'None of those clients were found in TLD.');
  say('Making the campaign…');
  const day = new Date().toLocaleDateString([], { month: 'short', day: 'numeric' });
  const body: ImportBody = {
    name: `${carrier || file.name.replace(/\.[^.]+$/, '').slice(0, 40)}${missed ? ' missed payments' : ''} – ${day}`,
    carrier: carrier || null, folder: carrier || null, fileName: file.name, rowsIn: table.body.length, mapping, rows: all,
  };
  return { ...(await api<ImportResult>('/import', { method: 'POST', body })), off, missing };
}

export function ImportPage() {
  useTitle('Import a file');
  const toast = useToast();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [step, setStep] = useState('');
  const run = useMutation({
    mutationFn: (file: File) => importFile(file, setStep),
    onSuccess: (r) => {
      for (const key of ['campaigns', 'folders', 'client']) void client.invalidateQueries({ queryKey: [key] });
      toast(`Imported ${r.clients.toLocaleString()} clients`);
    },
    onError: (e) => toast(e.message),
  });

  function open(file: File | undefined) {
    if (!file || run.isPending) return;
    run.mutate(file, {
      onSuccess: (r) => {
        if (!r.missing.length) void navigate({ to: '/campaigns/$id', params: { id: r.campaignId } });
      },
    });
  }

  if (run.data?.missing.length) {
    const { campaignId, clients, missing, off } = run.data;
    return (
      <div className="card flex max-h-full flex-col gap-3 bg-white p-5">
        <div className="flex items-center gap-3">
          <b className="text-[15px]" data-testid="import-summary">{clients.toLocaleString()} imported, {missing.length.toLocaleString()} left out</b>
          <button className="btn ml-auto" onClick={() => run.reset()}>Import another</button>
          <Link className="btn-primary" to="/campaigns/$id" params={{ id: campaignId }}>Open campaign</Link>
        </div>
        <span className="text-ink-2">{off ? "These clients have no phone number in the file, and TLD isn't connected to look them up:" : "These clients have no phone number in the file, and TLD had no sure match:"}</span>
        <ul className="grid min-h-0 grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-x-4 gap-y-1 overflow-auto">
          {missing.map((name, i) => <li key={i}>{name}</li>)}
        </ul>
      </div>
    );
  }

  const drop = (e: DragEvent) => {
    e.preventDefault();
    open(e.dataTransfer.files[0]);
  };
  return (
    <label onDragOver={(e) => e.preventDefault()} onDrop={drop}
      className="card flex h-full cursor-pointer flex-col items-center justify-center gap-2 border-2 border-dashed border-[#c5d3e4] bg-white text-center hover:border-navy">
      <input type="file" className="sr-only" aria-label="Carrier file" accept=".csv,.xlsx,.xls,.xlsm,.txt" disabled={run.isPending}
        onChange={(e) => { open(e.target.files?.[0]); e.target.value = ''; }} />
      <span className="mb-2 grid size-16 place-items-center rounded-full bg-canvas"><Icon name="upload" className="size-7" /></span>
      <b className="text-[17px] font-semibold">{run.isPending ? step : 'Drop a file here, or click to choose'}</b>
      <span className="text-ink-2">{run.isPending ? 'Keep this page open' : 'Lapse lists and commission statements. The campaign is made for you, and missing phone numbers come from TLD.'}</span>
    </label>
  );
}
