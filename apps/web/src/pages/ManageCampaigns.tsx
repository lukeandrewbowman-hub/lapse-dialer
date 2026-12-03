import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import type { Campaign } from '@npd/shared';
import { useTitle } from '../layout/AppLayout';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { campaignsQuery, foldersQuery } from '../lib/queries';

const columns = 'grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_90px_110px_250px] items-center gap-3 px-4';

export function ManageCampaigns() {
  useTitle('Manage campaigns');
  const client = useQueryClient();
  const toast = useToast();
  const campaigns = useQuery(campaignsQuery).data;
  const folders = useQuery(foldersQuery).data ?? [];
  const [showArchived, setShowArchived] = useState(false);
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['campaigns'] });
    void client.invalidateQueries({ queryKey: ['folders'] });
  };
  const run = useMutation({
    mutationFn: ({ path, method, body }: { path: string; method: 'POST' | 'PATCH' | 'DELETE'; body?: object }) => api(path, { method, body: body ?? {} }),
    onSuccess: refresh,
    onError: (e) => toast(e.message),
  });
  const edit = (c: Campaign, body: object) => run.mutate({ path: `/campaigns/${c.id}`, method: 'PATCH', body });

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const f = Object.fromEntries(new FormData(form)) as Record<string, string>;
    run.mutate({ path: '/campaigns', method: 'POST', body: { name: f.name, carrier: f.carrier || null, folderId: f.folderId || null, maxTries: Number(f.maxTries) } }, { onSuccess: () => form.reset() });
  }
  function addFolder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    run.mutate({ path: '/folders', method: 'POST', body: { name: new FormData(form).get('folder') } }, { onSuccess: () => form.reset() });
  }
  const shown = (campaigns ?? []).filter((c) => showArchived || !c.archived);
  return (
    <div className="flex h-full flex-col gap-4 overflow-auto pb-2">
      <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-4">
        <form onSubmit={create} className="card grid grid-cols-[1.4fr_1fr_1fr_90px_auto] gap-3 bg-white p-4">
          <input className="field" name="name" placeholder="New campaign name" aria-label="Campaign name" required />
          <input className="field" name="carrier" placeholder="Carrier" aria-label="Carrier" />
          <select className="field" name="folderId" aria-label="Folder" defaultValue="">
            <option value="">No folder</option>
            {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
          <select className="field" name="maxTries" aria-label="Tries per client" defaultValue="3" title="Tries per client">
            {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} tries</option>)}
          </select>
          <button className="btn-primary">Create</button>
        </form>
        <form onSubmit={addFolder} className="card flex gap-3 bg-white p-4">
          <input className="field" name="folder" placeholder="New folder" aria-label="Folder name" required />
          <button className="btn">Add folder</button>
        </form>
      </div>
      <p className="text-ink-2">Importing carrier files comes next. For now, open a campaign and add clients by hand.</p>
      <div className="card overflow-hidden bg-white">
        <div className={`${columns} h-9 border-b border-line text-[11.5px] text-ink-3`}>
          <span>Campaign</span><span>Folder</span><span>Tries</span><span>Clients</span>
          <label className="flex items-center justify-end gap-1.5"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />Show archived</label>
        </div>
        {!campaigns && <p className="p-4 text-ink-3">Loading…</p>}
        {campaigns && !shown.length && <p className="p-4 text-ink-3">No campaigns yet.</p>}
        {shown.map((c) => (
          <div key={c.id} className={`${columns} h-14 border-b border-line last:border-0 ${c.archived ? 'opacity-60' : ''}`}>
            <input className="field font-semibold" aria-label={`Name of ${c.name}`} defaultValue={c.name} key={c.name}
              onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== c.name && edit(c, { name: e.target.value.trim() })} />
            <select className="field" aria-label={`Folder of ${c.name}`} value={c.folderId ?? ''} onChange={(e) => edit(c, { folderId: e.target.value || null })}>
              <option value="">No folder</option>
              {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
            <select className="field" aria-label={`Tries for ${c.name}`} value={c.maxTries} onChange={(e) => edit(c, { maxTries: Number(e.target.value) })}>
              {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            <span className="font-mono">{c.total.toLocaleString()}</span>
            <div className="flex justify-end gap-2">
              <Link to="/campaigns/$id" params={{ id: c.id }} className="btn">Open</Link>
              <button className="btn" onClick={() => edit(c, { archived: !c.archived })}>{c.archived ? 'Restore' : 'Archive'}</button>
              <button className="btn text-bad" onClick={() => {
                if (confirm(`Delete "${c.name}" and its ${c.total} clients' places in it? Call history is kept.`)) run.mutate({ path: `/campaigns/${c.id}`, method: 'DELETE' });
              }}>Delete</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
