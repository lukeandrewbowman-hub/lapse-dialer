import { keepPreviousData, useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { formatCents, formatPhone, hourLabel, OUTCOME_COLORS, OUTCOME_KINDS, outcomeKind, type AuditRow, type Outcome, type OutcomeKind, type Settings, type User } from '@npd/shared';
import { useTitle } from '../layout/AppLayout';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { rulesQuery } from '../lib/queries';
import { meQuery } from '../lib/session';
import { MySettings } from './MySettings';
import { UsersTab } from './Users';

/** Everyone has their own settings. The team's are for admins. */
const TABS = { mine: 'My settings', users: 'Users', outcomes: 'Outcomes', rules: 'Team rules', log: 'Change log' };
type Tab = keyof typeof TABS;

export function SettingsPage() {
  useTitle('Settings');
  const admin = useSuspenseQuery(meQuery).data?.role === 'admin';
  const [tab, setTab] = useState<Tab>('mine');
  return (
    <div className="flex h-full min-h-0 flex-col gap-3.5">
      {admin && <div role="tablist" className="flex shrink-0 border-b border-line">
        {(Object.keys(TABS) as Tab[]).map((key) => (
          <button key={key} role="tab" aria-selected={tab === key} onClick={() => setTab(key)} className="tab">{TABS[key]}</button>
        ))}
      </div>}
      <div className="min-h-0 flex-1 overflow-auto pb-2">
        {tab === 'mine' && <MySettings />}
        {tab === 'users' && <UsersTab />}
        {tab === 'outcomes' && <OutcomesTab />}
        {tab === 'rules' && <RulesTab />}
        {tab === 'log' && <LogTab />}
      </div>
    </div>
  );
}

const kinds = Object.entries(OUTCOME_KINDS) as [OutcomeKind, { label: string }][];
const columns = 'grid grid-cols-[76px_minmax(0,1.2fr)_minmax(0,1fr)_130px_44px_96px] items-center gap-3 px-4';

function OutcomesTab() {
  const client = useQueryClient();
  const toast = useToast();
  const list = useQuery({ queryKey: ['outcomes', 'all'], queryFn: () => api<Outcome[]>('/outcomes/all') });
  const save = useMutation({
    mutationFn: ({ path, method, body }: { path: string; method: 'POST' | 'PATCH'; body: object }) => api(path, { method, body }),
    onError: (e) => toast(e.message),
    onSettled: () => client.invalidateQueries({ queryKey: ['outcomes'] }),
  });
  const edit = (id: string, body: object) => save.mutate({ path: `/outcomes/${id}`, method: 'PATCH', body });
  const on = (list.data ?? []).filter((o) => o.active);
  function move(index: number, by: number) {
    const ids = on.map((o) => o.id);
    [ids[index], ids[index + by]] = [ids[index + by]!, ids[index]!];
    save.mutate({ path: '/outcomes/order', method: 'POST', body: { ids } });
  }
  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    save.mutate({ path: '/outcomes', method: 'POST', body: Object.fromEntries(new FormData(form)) }, { onSuccess: () => form.reset() });
  }
  const arrow = 'grid size-8 cursor-pointer place-items-center rounded-lg text-accent hover:bg-tint disabled:cursor-default disabled:opacity-25';
  const select = (props: object) => <select className="field" {...props}>{kinds.map(([key, k]) => <option key={key} value={key}>{k.label}</option>)}</select>;
  return (
    <>
      <form onSubmit={add} className="card mb-3.5 grid grid-cols-[1.2fr_1fr_auto] gap-3 p-4">
        <input className="field" name="name" placeholder="New outcome" aria-label="New outcome" maxLength={40} required />
        {select({ name: 'kind', 'aria-label': 'What it means' })}
        <button className="btn-primary">Add</button>
      </form>
      <div className="card overflow-hidden">
        <div className={`${columns} table-head`}><span>Order</span><span>Name</span><span>What it means</span><span>Color</span><span title="Has its own page in the menu">Track</span><span /></div>
        {list.error && <p className="p-4 text-bad">{list.error.message}</p>}
        {list.data?.map((o, i) => (
          <div key={o.id} data-testid="outcome-row" className={`${columns} h-12 border-b border-line last:border-0 ${o.active ? '' : 'opacity-60'}`}>
            <span className="flex">{o.active && <>
              <button className={arrow} aria-label={`Move ${o.name} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
              <button className={arrow} aria-label={`Move ${o.name} down`} disabled={i === on.length - 1} onClick={() => move(i, 1)}>↓</button>
            </>}</span>
            <input className="field" aria-label={`Name of ${o.name}`} key={o.name} defaultValue={o.name} maxLength={40} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
              onBlur={(e) => {
                const name = e.target.value.trim();
                if (!name) e.target.value = o.name;
                else if (name !== o.name) edit(o.id, { name });
              }} />
            {select({ 'aria-label': `What ${o.name} means`, value: outcomeKind(o), disabled: o.autoSave, onChange: (e: { target: { value: string } }) => edit(o.id, { kind: e.target.value }) })}
            <select className="field" aria-label={`Color of ${o.name}`} value={o.color ?? ''} onChange={(e) => edit(o.id, { color: e.target.value || null })}>
              <option value="">None</option>
              {Object.entries(OUTCOME_COLORS).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
            </select>
            <span className="text-center">{o.isFinal && <input type="checkbox" className="size-4 cursor-pointer accent-navy" aria-label={`Track ${o.name}`} checked={o.tracked} onChange={(e) => edit(o.id, { tracked: e.target.checked })} />}</span>
            {o.autoSave
              ? <span className="text-[12px] text-ink-3" title="Saved by itself when the agent doesn't pick an outcome">Automatic</span>
              : <button className="btn" onClick={() => edit(o.id, { active: !o.active })}>{o.active ? 'Turn off' : 'Turn on'}</button>}
          </div>
        ))}
      </div>
    </>
  );
}

const NUMBERS: [Exclude<keyof Settings, 'callingHours'>, string, string, number, number][] = [
  ['maxTries', 'Tries per client', 'For new campaigns. Each campaign can have its own.', 1, 5],
  ['answeredTalkSeconds', 'Seconds that count as answered', 'Shorter calls count as not answered.', 5, 300],
  ['outcomeAutoSaveSeconds', 'Seconds before an outcome saves itself', 'Only when nobody answered.', 10, 300],
  ['streakMinutes', 'Minutes before tries start over', 'After a longer gap, the next call is try 1 again.', 1, 240],
  ['claimMinutes', 'Minutes an agent holds a client', 'Nobody else can call them during this time.', 5, 120],
  ['redialMinutes', 'Minutes before calling someone again', 'After anyone dials a client, the dialer waits this long. Callbacks and Start skip the wait.', 0, 1440],
  ['graceDays', 'Grace days in carrier files', 'Added to the paid-to date when a file has no lapse date.', 0, 90],
];

function RulesTab() {
  const client = useQueryClient();
  const toast = useToast();
  const rules = useQuery(rulesQuery).data;
  const save = useMutation({
    mutationFn: (body: Partial<Settings>) => api<Settings>('/rules', { method: 'PATCH', body }),
    onSuccess: (saved) => {
      client.setQueryData(rulesQuery.queryKey, saved);
      toast('Saved');
    },
    onError: (e) => toast(e.message),
  });
  if (!rules) return <p className="text-ink-3">Loading…</p>;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { start, end, ...rest } = Object.fromEntries([...new FormData(event.currentTarget)].map(([k, v]) => [k, Number(v)]));
    save.mutate({ ...rest, callingHours: { start: start!, end: end! } });
  }
  const hours = (name: 'start' | 'end', from: number) => (
    <select className="field" name={name} aria-label={name === 'start' ? 'First hour' : 'Last hour'} defaultValue={rules.callingHours[name]}>
      {Array.from({ length: 13 }, (_, i) => from + i).map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
    </select>
  );
  return (
    <form onSubmit={submit} className="card p-5">
      <div className="grid grid-cols-2 gap-x-6 gap-y-5">
        <div className="col-span-2 rounded-[10px] bg-canvas p-4">
          <b className="font-semibold">Calling hours</b>
          <p className="mt-0.5 mb-2.5 text-ink-2">In each client's own time zone. Clients outside these hours are skipped. The law allows 8 AM to 9 PM at most.</p>
          <div className="grid w-[300px] grid-cols-[1fr_auto_1fr] items-center gap-2">{hours('start', 8)}<span>to</span>{hours('end', 9)}</div>
        </div>
        {NUMBERS.map(([key, label, hint, min, max]) => (
          <label key={key} className="grid grid-cols-[minmax(0,1fr)_84px] items-center gap-3">
            <span><b className="font-semibold">{label}</b><br /><span className="text-[12px] text-ink-2">{hint}</span></span>
            <input className="field text-right font-mono" name={key} type="number" min={min} max={max} required defaultValue={rules[key]} />
          </label>
        ))}
      </div>
      <div className="mt-5 flex justify-end"><button className="btn-primary px-5" disabled={save.isPending}>Save</button></div>
    </form>
  );
}

const RULE_NAMES: Record<string, string> = { callingHours: 'Calling hours', ...Object.fromEntries(NUMBERS.map(([key, label]) => [key, label])) };
const shown = (value: unknown): string => {
  const hours = value as { start: number; end: number } | null;
  return hours && typeof hours === 'object' && 'start' in hours ? `${hourLabel(hours.start)}–${hourLabel(hours.end)}` : String(value);
};

/** One change in plain words. */
function describe({ action, target, detail }: AuditRow): string {
  const d = detail ?? {};
  const who = target ?? (d.name as string | undefined) ?? 'something since deleted';
  const phone = (value: unknown) => formatPhone(String(value ?? ''));
  switch (action) {
    case 'user.create': return `Added ${who} as ${d.role}`;
    case 'user.create-admin': return `Made ${who} an admin`;
    case 'user.invite': return `Made a password link for ${who}`;
    case 'user.update': {
      const parts = [d.role && `role to ${d.role}`, d.ctmUserId !== undefined && 'CTM user ID', d.name && 'name'].filter(Boolean).join(', ');
      return d.active === undefined ? `Changed ${who}: ${parts || 'details'}` : `Turned ${d.active ? 'on' : 'off'} ${who}'s account`;
    }
    case 'campaign.create': return `Created campaign ${who}`;
    case 'campaign.import': return `Imported a file into ${who}`;
    case 'campaign.delete': return `Deleted campaign ${d.name ?? ''}`;
    case 'campaign.update': return d.archived === undefined ? `Changed campaign ${who}` : `${d.archived ? 'Archived' : 'Restored'} campaign ${who}`;
    case 'entry.remove': return `Took ${d.client || phone(target)} out of campaign ${d.campaign}`;
    case 'folder.create': return `Created folder ${d.name}`;
    case 'folder.delete': return 'Deleted a folder';
    case 'note.reveal': return `Showed hidden numbers in a note on ${phone(d.phone)}`;
    case 'product.rename': return d.name ? `Renamed product ${target} to ${d.name}` : `Removed the name given to product ${target}`;
    case 'product.create': return `Added product ${d.name}`;
    case 'product.update': return d.to ? `Renamed product ${d.name} to ${d.to}` : `Changed the commission for ${d.name}`;
    case 'deal.delete': return `Deleted ${d.client}'s deal (${formatCents(Number(d.premiumCents))} a month)`;
    case 'pay.base': return `Base pay for ${d.name}: ${formatCents(Number(d.weeklyCents))} a week from ${d.week}`;
    case 'callback.delete': return `Deleted the callback with ${phone(target)}`;
    case 'result.delete': return `Deleted ${d.name} for ${phone(target)}`;
    case 'dnc.add': return d.count ? `Added ${d.count} numbers to the Do Not Call list` : `Added ${phone(target)} to the Do Not Call list`;
    case 'dnc.remove': return `Took ${phone(target)} off the Do Not Call list`;
    case 'setting.update': return `${RULE_NAMES[target ?? ''] ?? target}: ${shown(d.from)} to ${shown(d.to)}`;
    case 'outcome.create': return `Added outcome ${who}`;
    case 'outcome.order': return 'Changed the order of outcomes';
    case 'outcome.update': {
      const name = d.name as { from: string; to: string } | undefined;
      const kind = d.kind as { to: OutcomeKind } | undefined;
      if (name) return `Renamed outcome ${name.from} to ${name.to}`;
      if (kind) return `Outcome ${who} now means "${OUTCOME_KINDS[kind.to].label}"`;
      if (d.color !== undefined) return `Changed the color of outcome ${who}`;
      if (d.tracked !== undefined) return `${d.tracked ? 'Started' : 'Stopped'} tracking outcome ${who}`;
      return `Turned ${d.active ? 'on' : 'off'} outcome ${who}`;
    }
    default: return `${action} ${target ?? ''}`;
  }
}

function LogTab() {
  const [userId, setUserId] = useState('');
  const [skip, setSkip] = useState(0);
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users') }).data ?? [];
  const log = useQuery({
    queryKey: ['audit', userId, skip],
    queryFn: () => api<{ rows: AuditRow[]; more: boolean }>(`/audit?skip=${skip}${userId ? `&userId=${userId}` : ''}`),
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  return (
    <div className="card overflow-hidden">
      <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
        <select className="field max-w-[220px]" aria-label="Changes by" value={userId} onChange={(e) => { setUserId(e.target.value); setSkip(0); }}>
          <option value="">Everyone</option>
          {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
        <button className="btn ml-auto" disabled={!skip} onClick={() => setSkip(Math.max(0, skip - 100))}>Newer</button>
        <button className="btn" disabled={!log.data?.more} onClick={() => setSkip(skip + 100)}>Older</button>
      </div>
      {log.error && <p className="p-4 text-bad">{log.error.message}</p>}
      {log.data && !log.data.rows.length && <p className="p-4 text-ink-3">No changes yet.</p>}
      {log.data?.rows.map((r) => (
        <div key={r.id} data-testid="log-row" className="grid min-h-10 grid-cols-[150px_150px_minmax(0,1fr)] items-center gap-3 border-b border-line px-4 py-1.5 last:border-0">
          <span className="text-ink-2">{new Date(r.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
          <b className="truncate font-medium">{r.by ?? 'System'}</b><span>{describe(r)}</span>
        </div>
      ))}
    </div>
  );
}
