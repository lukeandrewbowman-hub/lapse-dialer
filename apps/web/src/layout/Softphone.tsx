import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { formatPhone, normalizePhone } from '@npd/shared';
import { Icon, type IconName } from '../components/Icon';
import { initials, mmss } from '../lib/format';
import { clientQuery, directoryQuery, statsQuery } from '../lib/queries';
import { isAway, type ParkedCall } from '../phone/ctm';
import { useToast } from './toast';
import { dialerBusy, useDialerState, usePhone, usePhoneState } from './PhoneProvider';

const PAD = [['1', ''], ['2', 'ABC'], ['3', 'DEF'], ['4', 'GHI'], ['5', 'JKL'], ['6', 'MNO'], ['7', 'PQRS'], ['8', 'TUV'], ['9', 'WXYZ'], ['*', ''], ['0', '+'], ['#', '']] as const;

function useSeconds(since: number | null) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!since) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [since]);
  return since ? Math.max(0, Math.floor((now - since) / 1000)) : 0;
}

function StatusMenu() {
  const { ctm, openDrawer, setStatus } = usePhone();
  const status = usePhoneState((s) => s.context.status);
  const [open, setOpen] = useState(false);
  const toast = useToast();
  const list = ctm?.statusList() ?? [];
  const away = isAway(status);
  return (
    <div className="relative">
      <button
        className="flex h-7 cursor-pointer items-center gap-1.5 rounded-full bg-canvas px-2.5 text-[12px] font-semibold capitalize"
        onClick={() => (list.length && ctm?.has('setStatus') ? setOpen(!open) : openDrawer('Change your status at the top of this panel'))}
      >
        <i className={`size-[7px] rounded-full ${away ? 'bg-[#c97a12]' : 'bg-good'}`} />
        {status || 'Ready'}
      </button>
      {open && (
        <div className="absolute top-8 right-0 z-20 flex min-w-[170px] flex-col rounded-[10px] bg-white p-1 shadow-pop">
          {list.map((s) => (
            <button key={s} className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-left capitalize hover:bg-canvas"
              onClick={() => {
                setStatus(s);
                toast(`Status: ${s}`);
                setOpen(false);
              }}>
              <i className={`size-[7px] rounded-full ${isAway(s) ? 'bg-[#c97a12]' : 'bg-good'}`} />{s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function CallFrom() {
  const { callerId, setCallerId } = usePhone();
  const { data, error } = useQuery(directoryQuery);
  if (error) return <p className="text-[12px] text-ink-3">{error.message}</p>;
  if (!data?.numbers.length) return null;
  return (
    <label className="flex items-center gap-2 text-[12px] text-ink-3">Call from
      <select className="min-w-0 flex-1 cursor-pointer truncate bg-transparent text-right font-medium text-ink-2 outline-none" value={data.numbers.some((n) => n.id === callerId) ? callerId : ''}
        onChange={(e) => setCallerId(e.target.value)}>
        <option value="">CTM default</option>
        {data.numbers.map((n) => <option key={n.id} value={n.id}>{[n.name, formatPhone(n.number)].filter(Boolean).join(' · ')}</option>)}
      </select>
    </label>
  );
}

const spent = (seconds: number) => (seconds < 3600 ? `${Math.floor(seconds / 60)}m` : `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`);

function Today() {
  const s = useQuery(statsQuery).data;
  const tile = (value: string | number, label: string) => (
    <div className="py-2 text-center"><b className="block font-mono text-[17px] font-semibold tracking-[-0.01em]">{value}</b><span className="text-[11.5px] text-ink-3">{label}</span></div>
  );
  return (
    <div className="grid grid-cols-3 border-b border-line" data-testid="phone-today" title="Today">
      {tile(s?.dials ?? 0, 'Outbound')}{tile(s?.inbound ?? 0, 'Inbound')}{tile(spent(s?.talkSeconds ?? 0), 'Talk time')}
    </div>
  );
}

function DialPad() {
  const { callNumber, ctm, dialer, openDrawer } = usePhone();
  const ready = usePhoneState((s) => s.matches('ready'));
  const [value, setValue] = useState('');
  const [panel, setPanel] = useState<'' | 'keypad' | 'parked'>('');
  const parked = useQuery({ queryKey: ['parked'], queryFn: () => ctm!.parked(), enabled: !!ctm && ready, refetchInterval: 30_000, retry: false });
  const toast = useToast();
  const pickUp = (call: ParkedCall) => {
    if (dialerBusy(dialer.getSnapshot())) return toast('Pause dialing first');
    if (!ctm?.answer(call.id)) return openDrawer('Pick up the parked call here');
    toast(`Picking up ${call.name || formatPhone(call.number)}`);
    setPanel('');
  };
  const toggle = (name: 'keypad' | 'parked') => {
    if (name === 'parked' && panel !== name) void parked.refetch();
    setPanel(panel === name ? '' : name);
  };
  const tab = (name: 'keypad' | 'parked', label: string) => (
    <button className={`btn h-9 ${panel === name ? 'bg-navy text-white hover:bg-navy-hi' : ''}`} aria-expanded={panel === name} onClick={() => toggle(name)}><Icon name={name === 'keypad' ? 'keypad' : 'park'} className="size-4" />{label}</button>
  );
  const go = () => {
    const number = normalizePhone(value);
    if (!number) return toast('Enter a 10-digit number');
    void callNumber(number).then(() => setValue(''));
  };
  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-center gap-2 rounded-[10px] bg-canvas px-3">
        <input className="h-11 min-w-0 flex-1 bg-transparent font-mono text-[17px] outline-none" inputMode="tel" placeholder="Enter a number" aria-label="Number to call"
          value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') go(); }} />
        <button className="cursor-pointer px-1 text-ink-3" aria-label="Delete" onClick={() => setValue(value.slice(0, -1))}>⌫</button>
      </div>
      <button className="btn-good h-11" onClick={go}><Icon name="phone" className="size-4" />Call</button>
      <div className="grid grid-cols-2 gap-2">
        {tab('keypad', 'Keypad')}
        {tab('parked', parked.data?.length ? `Parked (${parked.data.length})` : 'Parked')}
      </div>
      {panel === 'keypad' && (
        <div className="grid grid-cols-3 gap-2">
          {PAD.map(([digit, letters]) => (
            <button key={digit} className="flex h-12 cursor-pointer flex-col items-center justify-center rounded-[10px] bg-white shadow-[0_0_0_1px_var(--color-line)] hover:bg-canvas" onClick={() => setValue(value + digit)}>
              <b className="text-[16px] font-medium">{digit}</b><small className="text-[9px] tracking-wider text-ink-3">{letters}</small>
            </button>
          ))}
        </div>
      )}
      {panel === 'parked' && (
        <div className="max-h-52 overflow-auto rounded-[10px] shadow-[0_0_0_1px_var(--color-line)]" aria-label="Parked calls">
          {parked.error ? <p className="px-3 py-2 text-ink-3">Couldn't load parked calls.</p>
            : !parked.data?.length && <p className="px-3 py-2 text-ink-3">{parked.isFetching ? 'Loading…' : 'No parked calls.'}</p>}
          {!parked.error && parked.data?.map((c) => (
            <div key={c.id} className="flex items-center gap-2 px-3 py-2">
              <div className="min-w-0 flex-1">
                {c.name && <b className="block truncate font-medium">{c.name}</b>}
                <span className="font-mono text-ink-2">{c.number ? formatPhone(c.number) : 'Unknown number'}</span>
              </div>
              <button className="btn-good h-8" disabled={!ready} onClick={() => pickUp(c)}>Answer</button>
            </div>
          ))}
        </div>
      )}
      <CallFrom />
    </div>
  );
}

/** Who calls which of our numbers: clients call the 877 one, lead vendors call the others. */
const lineName = (dialed: string) => (dialed.startsWith('877') ? 'Customer service' : 'Lead vendor');

function Line() {
  const { ctm } = usePhone();
  const { direction, ringId } = usePhoneState((s) => s.context);
  const { data } = useQuery({ queryKey: ['line', ringId], queryFn: () => ctm!.dialedNumber(ringId!), enabled: !!ctm && direction === 'in' && !!ringId, staleTime: Infinity });
  if (direction !== 'in' || !data) return null;
  return <span className="rounded-full bg-tint px-3 py-1 text-[12.5px] font-semibold text-navy" data-testid="line">{lineName(data)}</span>;
}

function OnCall() {
  const { phone, ctm, openDrawer } = usePhone();
  const toast = useToast();
  const state = usePhoneState((s) => s.value);
  const c = usePhoneState((s) => s.context);
  const target = useDialerState((s) => (s.matches('calling') || s.matches('movingOn') ? s.context.target : null));
  const seconds = useSeconds(c.connectedAt);
  const [panel, setPanel] = useState<'' | 'transfer' | 'add'>('');
  const [number, setNumber] = useState('');
  const [resuming, setResuming] = useState(false);
  const [parking, setParking] = useState(false);
  const live = state === 'live';
  const known = useQuery(clientQuery(target ? '' : c.number)).data?.client?.name;
  const agents = useQuery(directoryQuery).data?.agents ?? [];
  const name = target?.name ?? known ?? (c.number ? formatPhone(c.number) : 'Unknown caller');
  const shown = target ? formatPhone(target.phone) : known ? formatPhone(c.number) : '';
  const run = (ok: boolean | undefined, why: string) => ok || openDrawer(why);
  async function hold() {
    if (!c.held) return void (ctm?.hold() && phone.send({ type: 'TOGGLE_HOLD' }));
    setResuming(true);
    const ok = await ctm?.resume();
    setResuming(false);
    if (ok) phone.send({ type: 'TOGGLE_HOLD' });
    else {
      toast(`Resume failed: ${ctm?.problem || 'phone not ready'}`);
      openDrawer('Still on hold: press Take off Hold here');
    }
  }
  async function park() {
    setParking(true);
    const ok = await ctm?.park();
    setParking(false);
    if (ok) toast('Call parked');
    else {
      toast(`Park failed: ${ctm?.problem || 'phone not ready'}`);
      openDrawer('Not parked: press Park here');
    }
  }

  if (state === 'ringing') {
    return (
      <div className="flex flex-col items-center gap-3 p-5">
        <Line />
        <div className="grid size-16 place-items-center rounded-full bg-linear-to-br from-navy-hi to-navy text-[19px] font-semibold text-white">{initials(name)}</div>
        <b className="text-[17px] font-semibold tracking-[-0.01em]">{name}</b>
        <span className="text-ink-2">{shown && `${shown} · `}Incoming call…</span>
        <div className="grid w-full grid-cols-2 gap-2">
          <button className="btn-bad h-11" onClick={() => phone.send({ type: 'DECLINE' })}>Decline</button>
          <button className="btn-good h-11" onClick={() => (ctm?.answer(c.ringId) ? phone.send({ type: 'ANSWER' }) : openDrawer('Press Answer here'))}>Answer</button>
        </div>
      </div>
    );
  }
  const typed = number.trim().toLowerCase();
  const team = agents.filter((a) => !typed || a.name.toLowerCase().includes(typed) || a.email.toLowerCase().includes(typed));
  const moveTo = (agent: { id: string; name: string }) => {
    if (run(panel === 'add' ? ctm?.addAgent(agent.id) : ctm?.transferToAgent(agent.id), 'Transfer here')) toast(`${panel === 'add' ? 'Adding' : 'Transferring to'} ${agent.name}`);
    setPanel('');
    setNumber('');
  };
  const move = () => {
    const n = normalizePhone(number);
    if (!n) return toast('Pick a teammate or enter a 10-digit number');
    if (run(panel === 'add' ? ctm?.add(n) : ctm?.transfer(n), 'Transfer here')) toast(`${panel === 'add' ? 'Adding' : 'Transferring to'} ${formatPhone(n)}`);
    setPanel('');
    setNumber('');
  };
  const control = 'flex h-16 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl text-[12px] font-medium shadow-[0_0_0_1px_var(--color-line)] transition disabled:cursor-default disabled:opacity-40';
  const look = (pressed = false) => `${control} ${pressed ? 'bg-navy text-white hover:bg-navy-hi' : 'bg-white hover:bg-canvas'}`;
  const icon = (name: IconName) => <Icon name={name} className="size-5" />;
  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex flex-col items-center gap-1 py-1">
        <Line />
        <div className="grid size-16 place-items-center rounded-full bg-linear-to-br from-navy-hi to-navy text-[19px] font-semibold text-white">{initials(name)}</div>
        <b className="mt-1 text-[17px] font-semibold tracking-[-0.01em]">{name}</b>
        {shown && <span className="font-mono text-ink-2">{shown}</span>}
        <span className="text-ink-2" data-testid="call-state">{live ? `${c.held ? 'On hold' : 'Connected'} · ${mmss(seconds)}` : state === 'answering' ? 'Answering…' : 'Calling…'}</span>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <button className={look(c.muted)} disabled={!live} onClick={() => ctm?.mute() && phone.send({ type: 'TOGGLE_MUTE' })}>{icon('mic')}{c.muted ? 'Unmute' : 'Mute'}</button>
        <button className={look(c.held)} disabled={!live || resuming} onClick={hold}>{icon(c.held ? 'play' : 'pause')}{c.held ? 'Resume' : 'Hold'}</button>
        <button className={look()} onClick={() => openDrawer('Use the keypad here to press menu options')}>{icon('keypad')}Keypad</button>
        <button className={look(panel === 'transfer')} disabled={!live} onClick={() => setPanel(panel === 'transfer' ? '' : 'transfer')}>{icon('transfer')}Transfer</button>
        <button className={look(panel === 'add')} disabled={!live} onClick={() => setPanel(panel === 'add' ? '' : 'add')}>{icon('plus')}Add call</button>
        <button className={look()} disabled={!live || parking} onClick={park}>{icon('park')}Park</button>
      </div>
      {panel && (
        <>
        <div className="flex gap-2">
          <input className="field" autoFocus placeholder="Teammate or phone number" aria-label={panel === 'add' ? 'Number to add' : 'Number to transfer to'}
            value={number} onChange={(e) => setNumber(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') move(); }} />
          <button className="btn" onClick={move}>{panel === 'add' ? 'Add' : 'Transfer'}</button>
        </div>
        {team.length > 0 && (
          <div className="max-h-40 overflow-auto rounded-[10px] shadow-[0_0_0_1px_var(--color-line)]" aria-label="Teammates">
            {team.map((a) => (
              <button key={a.id} className="flex w-full cursor-pointer items-center gap-2.5 px-3 py-2 text-left hover:bg-canvas" onClick={() => moveTo(a)}>
                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-tint text-[11px] font-semibold text-navy">{initials(a.name)}</span>
                <span className="truncate font-medium">{a.name}</span>
              </button>
            ))}
          </div>
        )}
        </>
      )}
      <button className="btn-bad h-11" onClick={() => run(ctm?.hangup(), 'Hang up here')}>Hang up</button>
    </div>
  );
}

export function Softphone() {
  const idle = usePhoneState((s) => !(s.matches('ringing') || s.matches('answering') || s.matches('dialing') || s.matches('live')));
  return (
    <section className="card bg-white" aria-label="Phone">
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <b className="text-[14.5px] font-semibold">Phone</b>
        <StatusMenu />
      </div>
      <Today />
      {idle ? <DialPad /> : <OnCall />}
    </section>
  );
}
