import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { CALLBACK_LIST, hasRole, type Campaign } from '@npd/shared';
import { ImportFile } from '../components/ImportFile';
import { useTitle } from '../layout/AppLayout';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { campaignsQuery, foldersQuery } from '../lib/queries';
import { meQuery } from '../lib/session';

const columns = 'grid grid-cols-[minmax(0,1fr)_84px_150px_auto] items-center gap-4 px-4';
const link = 'cursor-pointer font-medium text-accent hover:underline';

/** Every campaign in one place. Managers also import files and change campaigns here. */
export function CampaignsPage() {
  useTitle('Campaigns');
  const manager = hasRole(useSuspenseQuery(meQuery).data!.role, 'manager');
  const client = useQueryClient();
  const toast = useToast();
  const campaigns = useQuery(campaignsQuery).data;
  const folders = useQuery(foldersQuery).data ?? [];
  const [search, setSearch] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState('');
  const [creating, setCreating] = useState(false);
  const run = useMutation({
    mutationFn: ({ path, method, body }: { path: string; method: 'POST' | 'PATCH' | 'DELETE'; body?: object }) => api(path, { method, body: body ?? {} }),
    onSuccess: () => {
      for (const key of ['campaigns', 'folders']) void client.invalidateQueries({ queryKey: [key] });
    },
    onError: (e) => toast(e.message),
  });
  const edit = (c: Campaign, body: object) => run.mutate({ path: `/campaigns/${c.id}`, method: 'PATCH', body });

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const f = Object.fromEntries(new FormData(form)) as Record<string, string>;
    run.mutate({ path: '/campaigns', method: 'POST', body: { name: f.name, carrier: f.carrier || null, folderId: f.folderId || null, maxTries: Number(f.maxTries) } }, { onSuccess: () => setCreating(false) });
  }
  function addFolder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    run.mutate({ path: '/folders', method: 'POST', body: { name: new FormData(form).get('folder') } }, { onSuccess: () => form.reset() });
  }
  const tries = [1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n === 1 ? '1 try' : `${n} tries`}</option>);
  const places = <><option value="">No folder</option>{folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</>;
  const q = search.trim().toLowerCase();
  const shown = (campaigns ?? []).filter((c) => (showArchived || !c.archived) && c.name.toLowerCase().includes(q));
  const groups = [...folders, { id: null, name: 'No folder' }].map((f) => ({ ...f, list: shown.filter((c) => c.folderId === f.id) })).filter((g) => g.list.length);
  return (
    <div className="flex h-full flex-col gap-3.5 overflow-auto pb-2">
      {manager && <ImportFile campaigns={campaigns ?? []} folders={folders} />}
      <div className="card flex flex-wrap items-center gap-3 p-3.5">
        <input className="field max-w-64" placeholder="Search campaigns" aria-label="Search campaigns" value={search} onChange={(e) => setSearch(e.target.value)} />
        <label className="flex cursor-pointer items-center gap-1.5 text-ink-2"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />Show archived</label>
        {manager && <button className="btn ml-auto" aria-expanded={creating} onClick={() => setCreating(!creating)}>New campaign</button>}
        {manager && creating && (
          <div className="grid w-full grid-cols-[minmax(0,2.6fr)_minmax(0,1fr)] gap-4 border-t border-line pt-3">
            <form onSubmit={create} className="grid grid-cols-[1.6fr_.8fr_1fr_96px_auto] gap-2">
              <input className="field" name="name" placeholder="Campaign name" aria-label="Campaign name" required autoFocus />
              <input className="field" name="carrier" placeholder="Carrier" aria-label="Carrier" />
              <select className="field" name="folderId" aria-label="Folder" defaultValue="">{places}</select>
              <select className="field" name="maxTries" aria-label="Tries per client" defaultValue="3">{tries}</select>
              <button className="btn-primary">Create</button>
            </form>
            <form onSubmit={addFolder} className="flex gap-2"><input className="field" name="folder" placeholder="New folder" aria-label="Folder name" required /><button className="btn">Add folder</button></form>
          </div>
        )}
      </div>
      {!campaigns && <p className="text-ink-3">Loading…</p>}
      {campaigns && !shown.length && <p className="text-ink-3">{campaigns.length ? 'No campaigns match.' : 'No campaigns yet.'}</p>}
      {groups.map((g) => (
        <section key={g.id} className="card shrink-0 overflow-hidden">
          <h2 className="flex h-10 items-center gap-2 bg-canvas px-4 font-semibold">{g.name}<span className="font-mono text-ink-3">{g.list.length}</span></h2>
          {g.list.map((c) => {
            const done = c.total - c.toCall;
            return (
              <div key={c.id} data-testid="campaign-row" className={`border-b border-line last:border-0 ${c.archived ? 'opacity-60' : ''}`}>
                <div className={`${columns} min-h-14`}>
                  {c.name === CALLBACK_LIST ? <Link to="/callbacks" className="truncate text-[14.5px] font-semibold hover:text-accent">{c.name}</Link>
                    : <Link to="/campaigns/$id" params={{ id: c.id }} title={c.name} className="truncate text-[14.5px] font-semibold hover:text-accent">{c.name}</Link>}
                  <span className="text-right"><b className="font-mono font-semibold">{c.toCall.toLocaleString()}</b> <span className="text-ink-2">to call</span></span>
                  <span title={`${done.toLocaleString()} of ${c.total.toLocaleString()} done`}><span className="block text-right text-[12px] text-ink-2">{c.total.toLocaleString()} {c.total === 1 ? 'client' : 'clients'}</span>
                    <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-tint"><i className="block h-full rounded-full bg-accent" style={{ width: `${c.total ? (100 * done) / c.total : 0}%` }} /></span></span>
                  <span className="flex items-center justify-end gap-3">
                    {manager && <button className={link} aria-label={`Edit ${c.name}`} aria-expanded={editing === c.id} onClick={() => setEditing(editing === c.id ? '' : c.id)}>{editing === c.id ? 'Done' : 'Edit'}</button>}
                    <Link to="/campaigns/$id" params={{ id: c.id }} className="btn-primary h-8">Open</Link>
                  </span>
                </div>
                {editing === c.id && (
                  <div className="grid grid-cols-[minmax(0,1fr)_150px_100px_auto_auto] gap-2 bg-pane px-4 py-3">
                    <input className="field" aria-label={`Name of ${c.name}`} defaultValue={c.name} key={c.name} onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== c.name && edit(c, { name: e.target.value.trim() })} />
                    <select className="field" aria-label={`Folder of ${c.name}`} value={c.folderId ?? ''} onChange={(e) => edit(c, { folderId: e.target.value || null })}>{places}</select>
                    <select className="field" aria-label={`Tries for ${c.name}`} value={c.maxTries} onChange={(e) => edit(c, { maxTries: Number(e.target.value) })}>{tries}</select>
                    <button className="btn" onClick={() => edit(c, { archived: !c.archived })}>{c.archived ? 'Restore' : 'Archive'}</button>
                    <button className="btn text-bad" onClick={() => {
                      if (confirm(`Delete "${c.name}" and its ${c.total} clients' places in it? Call history is kept.`)) run.mutate({ path: `/campaigns/${c.id}`, method: 'DELETE' });
                    }}>Delete</button>
                  </div>
                )}
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}
