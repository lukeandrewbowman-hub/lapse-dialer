import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { waitFor } from 'xstate';
import { formatPhone, normalizePhone } from '@npd/shared';
import { Icon, type IconName } from '../components/Icon';
import { Title } from '../components/Title';
import { AETNA, vendorOf } from '../lib/contacts';
import { initials, mmss } from '../lib/format';
import { clientQuery, directoryQuery, statsQuery, tldQuery } from '../lib/queries';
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
  const started = usePhoneState((s) => !(s.matches('starting') || s.matches('denied')));
  const [open, setOpen] = useState(false);
  const toast = useToast();
  const away = isAway(status);
  return (
    <div className="relative">
      <button
        className="flex h-7 cursor-pointer items-center gap-1.5 rounded-full bg-canvas px-3 text-[12px] font-semibold capitalize" data-testid="phone-status"
        onClick={() => (ctm?.has('setStatus') ? setOpen(!open) : openDrawer('Change your status at the top of this panel'))}
      >
        <i className={`size-[7px] rounded-full ${!started ? 'bg-ink-3' : away ? 'bg-warn' : 'bg-good'}`} />
        {!started ? 'Not ready' : away ? 'offline' : 'online'}
      </button>
      {open && (
        <div role="menu" className="absolute top-8 right-0 z-20 flex min-w-[130px] flex-col rounded-[10px] bg-card p-1 shadow-pop">
          {['online', 'offline'].map((s) => (
            <button key={s} role="menuitem" className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-left capitalize hover:bg-canvas"
              onClick={() => {
                setStatus(s);
                toast(`Status: ${s}`);
                setOpen(false);
              }}>
              <i className={`size-[7px] rounded-full ${isAway(s) ? 'bg-warn' : 'bg-good'}`} />{s}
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
  const picked = data.numbers.find((n) => n.id === callerId);
  const label = (n: typeof data.numbers[number]) => [n.name, formatPhone(n.number)].filter(Boolean).join(' · ');
  return (
    <div className="relative flex h-7 items-center gap-2 rounded-lg text-[12.5px] text-ink-3">
      Call from<span className="min-w-0 flex-1 truncate text-right font-medium text-ink">{picked ? label(picked) : 'CTM default'}</span><Icon name="down" className="size-3.5" />
      <select aria-label="Call from" className="menu-over" value={picked?.id ?? ''} onChange={(e) => setCallerId(e.target.value)}>
        <option value="" className="text-ink">CTM default</option>
        {data.numbers.map((n) => <option key={n.id} value={n.id} className="text-ink">{label(n)}</option>)}
      </select>
    </div>
  );
}

const spent = (seconds: number) => (seconds < 3600 ? `${Math.floor(seconds / 60)}m` : `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`);

function Today() {
  const s = useQuery(statsQuery).data;
  const tile = (value: string | number, label: string) => (
    <div className="text-center"><b className="block font-mono text-[18px] leading-6 font-semibold tracking-[-0.01em]">{value}</b><span className="text-[12.5px] text-ink-2">{label}</span></div>
  );
  return (
    <div className="mx-4 mt-3 grid grid-cols-3 divide-x divide-line border-b border-line pb-4" data-testid="phone-today" title="Today">
      {tile(s?.dials ?? 0, 'Outbound')}{tile(s?.inbound ?? 0, 'Inbound')}{tile(spent(s?.talkSeconds ?? 0), 'Talk time')}
    </div>
  );
}

function DialPad() {
  const { callNumber, ctm, dialer, openDrawer, onScreen } = usePhone();
  const ready = usePhoneState((s) => s.matches('ready'));
  /** The number of the client on screen is filled in until the agent changes it. */
  const [typed, setTyped] = useState<string | null>(null);
  useEffect(() => setTyped((t) => t || null), [onScreen?.phone]);
  const value = typed ?? (onScreen ? formatPhone(onScreen.phone) : '');
  const shown = onScreen && normalizePhone(value) === onScreen.phone ? onScreen : null;  const [panel, setPanel] = useState<'' | 'keypad' | 'parked'>('');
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
    <button className={`btn h-11 shadow-none ${panel === name ? 'bg-navy text-white hover:bg-navy-hi' : 'bg-canvas hover:bg-tint'}`} aria-expanded={panel === name} onClick={() => toggle(name)}><Icon name={name === 'keypad' ? 'keypad' : 'park'} className="size-4" />{label}</button>
  );
  const go = () => {
    const number = normalizePhone(value);
    if (!number) return toast('Enter a 10-digit number');
    void callNumber(number).then(() => setTyped(null));
  };
  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-center gap-2 rounded-xl border border-line px-3 focus-within:border-accent">
        <input className="h-11 min-w-0 flex-1 bg-transparent font-mono text-[16px] outline-none placeholder:text-ink-3" inputMode="tel" placeholder="Enter a number" aria-label="Number to call"
          value={value} onFocus={(e) => typed === null && e.target.select()} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') go(); }} />
        {value && <button className="cursor-pointer px-1 text-ink-3" aria-label="Delete" title={typed === null ? 'Clear the number' : 'Delete'} onClick={() => setTyped(typed === null ? '' : value.slice(0, -1))}>{typed === null ? '✕' : '⌫'}</button>}
      </div>
      <button className="btn-primary h-12 min-w-0 rounded-xl text-[15px]" onClick={go}><Icon name="phone" /><span className="truncate">Call{shown && ` ${shown.name.split(' ')[0] || formatPhone(shown.phone)}`}</span></button>
      <div className="grid grid-cols-2 gap-2">
        {tab('keypad', 'Keypad')}
        {tab('parked', parked.data?.length ? `Parked (${parked.data.length})` : 'Parked')}
      </div>
      {panel === 'keypad' && (
        <div className="grid grid-cols-3 gap-2">
          {PAD.map(([digit, letters]) => (
            <button key={digit} className="flex h-12 cursor-pointer flex-col items-center justify-center rounded-[10px] bg-card shadow-[0_0_0_1px_var(--color-line)] hover:bg-canvas" onClick={() => setTyped((typed ?? '') + digit)}>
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

function Line({ vendor }: { vendor: boolean }) {
  const { ctm } = usePhone();
  const { direction, ringId } = usePhoneState((s) => s.context);
  const { data } = useQuery({ queryKey: ['line', ringId], queryFn: () => ctm!.dialedNumber(ringId!), enabled: !vendor && !!ctm && direction === 'in' && !!ringId, staleTime: Infinity });
  const text = vendor ? 'Lead vendor (contact)' : direction === 'in' && data && lineName(data);
  return text && <span className="mt-1.5 rounded-full bg-tint px-2.5 py-0.5 text-[12px] font-semibold text-accent" data-testid="line">{text}</span>;
}

/** Who is on the phone, the same while ringing and talking. */
const Caller = ({ name, number, place, pulse, children }: { name: string; number: string; place?: string; pulse: boolean; children: ReactNode }) => (
  <div className="flex flex-col items-center text-center">
    <div className="relative my-4 grid size-24 place-items-center rounded-full bg-navy text-[30px] font-semibold text-white ring-8 ring-tint">
      {pulse && <i className="absolute inset-0 animate-ping rounded-full bg-navy/15 [animation-duration:1.8s]" />}{initials(name)}
    </div>
    <b className="mt-1 max-w-full truncate text-[20px] leading-7 font-semibold tracking-[-0.015em]">{name}</b>
    {number && <span className="text-ink-2">{number}</span>}
    {place && <span className="text-[12.5px] text-ink-3">{place}</span>}
    <Line vendor={!!place} />
    {children}
  </div>
);

/** A round button with its name underneath. */
function Round({ icon, label, look = 'bg-canvas text-ink group-hover:bg-tint', turned, big, ...props }: { icon: IconName; label: string; look?: string; turned?: boolean; big?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button className="group flex cursor-pointer flex-col items-center gap-1.5 text-[12.5px] text-ink-2 disabled:cursor-default disabled:opacity-40" {...props}>
      <span className={`grid place-items-center rounded-full transition ${big ? 'size-16' : 'size-13'} ${look}`}><Icon name={icon} className={`${big ? 'size-7' : 'size-5'} ${turned ? 'rotate-[135deg]' : ''}`} /></span>{label}
    </button>
  );
}
const RED = 'bg-bad text-white group-hover:bg-[#b02c2c]';
const PRESSED = 'bg-navy text-white';

function OnCall() {
  const { phone, ctm, hangUp, openDrawer } = usePhone();
  const toast = useToast();
  const state = usePhoneState((s) => s.value);
  const c = usePhoneState((s) => s.context);
  const target = useDialerState((s) => (s.matches('calling') || s.matches('movingOn') ? s.context.target : null));
  const seconds = useSeconds(c.connectedAt);
  const [panel, setPanel] = useState<'' | 'transfer' | 'add' | 'keypad'>('');
  const [number, setNumber] = useState('');
  const [resuming, setResuming] = useState(false);
  const [parking, setParking] = useState(false);
  const live = state === 'live';
  const file = useQuery(clientQuery(target ? '' : c.number)).data;
  const tld = useQuery(tldQuery(target ? '' : c.number)).data;
  const vendor = target ? undefined : vendorOf(c.number);
  const known = vendor?.name || (tld?.state === 'found' && tld.client.name) || file?.client?.name;
  const agents = useQuery(directoryQuery).data?.agents ?? [];
  const name = target?.name ?? (known || (c.number ? formatPhone(c.number) : 'Unknown caller'));
  const shown = target ? formatPhone(target.phone) : known ? formatPhone(c.number) : '';
  const run = (ok: boolean | undefined, why: string) => ok || void openDrawer(why);
  async function hold() {
    if (!c.held) return void (ctm?.hold() && phone.send({ type: 'TOGGLE_HOLD' }));
    setResuming(true);
    const ok = await ctm?.resume();
    setResuming(false);
    if (ok) phone.send({ type: 'TOGGLE_HOLD' });
    else toast(`Resume didn't work: ${ctm?.problem || 'phone not ready'}. Try again.`);
  }
  async function park() {
    setParking(true);
    const parked = !!ctm?.park() && (await waitFor(phone, (s) => !s.matches('live'), { timeout: 10_000 }).then(() => true, () => false));
    setParking(false);
    toast(parked ? 'Call parked' : "The call wasn't parked. Try again.");
  }
  // CTM's frame has the focus while the agent types to it.
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const back = () => setTyping(false);
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, []);
  const type = () => setTyping(!!ctm?.typeKeys());
  const keypad = () => {
    setPanel(panel === 'keypad' ? '' : 'keypad');
    if (panel !== 'keypad') type();
    else window.focus();
  };
  if (state === 'ringing') {
    return (
      <div className="px-4 pb-6">
        <Caller name={name} number={shown} place={vendor?.place} pulse><span className="mt-1.5 font-medium text-accent">Incoming call…</span></Caller>
        <div className="mt-6 flex justify-center gap-16">
          <Round big turned icon="phone" label="Decline" look={RED} onClick={() => phone.send({ type: 'DECLINE' })} />
          <Round big icon="phone" label="Answer" look="bg-good text-white group-hover:bg-[#0f7041]" onClick={() => void (ctm?.answer(c.ringId) ? phone.send({ type: 'ANSWER' }) : openDrawer('Press Answer here'))} />
        </div>
      </div>
    );
  }
  const typed = number.trim().toLowerCase();
  const team = panel === 'transfer' ? agents.filter((a) => !typed || a.name.toLowerCase().includes(typed) || a.email.toLowerCase().includes(typed)) : [];
  const done = (text: string) => {
    toast(text);
    setPanel('');
    setNumber('');
  };
  const moveTo = (agent: { id: string; name: string }) => run(ctm?.transferToAgent(agent.id), 'Transfer here') && done(`Transferring to ${agent.name}`);
  const add = (n: string, name = formatPhone(n)) => run(ctm?.add(n), 'Add them here') && done(`Adding ${name}`);
  const move = () => {
    const n = normalizePhone(number);
    if (!n) return toast(panel === 'add' ? 'Enter a 10-digit number' : 'Pick a teammate or enter a 10-digit number');
    if (panel === 'add') add(n);
    else if (run(ctm?.transfer(n), 'Transfer here')) done(`Transferring to ${formatPhone(n)}`);
  };
  return (
    <div className="flex flex-col gap-4 px-4 pb-5">
      <Caller name={name} number={shown} place={vendor?.place} pulse={!live}>
        <span className="mt-1.5 flex flex-col" data-testid="call-state">
          {live && <b className="font-mono text-[18px] font-semibold text-accent">{mmss(seconds)}</b>}
          <span className="text-[12.5px] text-ink-3">{live ? (c.held ? 'On hold' : 'Connected') : state === 'answering' ? 'Answering…' : 'Calling…'}</span>
        </span>
      </Caller>
      <div className="grid grid-cols-3 gap-y-4">
        <Round icon="mic" label={c.muted ? 'Unmute' : 'Mute'} look={c.muted ? PRESSED : undefined} disabled={!live} onClick={() => ctm?.mute() && phone.send({ type: 'TOGGLE_MUTE' })} />
        <Round icon="keypad" label="Keypad" look={panel === 'keypad' ? PRESSED : undefined} disabled={!live} onClick={keypad} />
        <Round icon={c.held ? 'play' : 'pause'} label={c.held ? 'Resume' : 'Hold'} look={c.held ? PRESSED : undefined} disabled={!live || resuming} onClick={hold} />
        <Round icon="plus" label="Add call" look={panel === 'add' ? PRESSED : undefined} disabled={!live} onClick={() => setPanel(panel === 'add' ? '' : 'add')} />
        <Round icon="transfer" label="Transfer" look={panel === 'transfer' ? PRESSED : undefined} disabled={!live} onClick={() => setPanel(panel === 'transfer' ? '' : 'transfer')} />
        <Round icon="park" label="Park" disabled={!live || parking} onClick={park} />
      </div>
      {panel === 'keypad' && (
        <div className="flex flex-col gap-2">
          <button className={`cursor-pointer rounded-xl px-3 py-2.5 font-medium ${typing ? 'bg-tint text-accent' : 'bg-canvas'}`} onClick={type}>{typing ? 'Type the numbers on your keyboard' : 'Click here, then type the numbers'}</button>
          <button className="btn" onClick={() => openDrawer('Press Keypad, then the numbers')}>Click the numbers instead</button>
        </div>
      )}
      {panel === 'add' && <button className="btn h-11 justify-between px-4" onClick={() => add(AETNA, 'Aetna')}><span>Add Aetna</span><span className="font-mono text-ink-2">{formatPhone(AETNA)}</span></button>}
      {(panel === 'add' || panel === 'transfer') && (
        <>
        <div className="flex gap-2">
          <input className="field" autoFocus placeholder={panel === 'add' ? 'Phone number' : 'Teammate or phone number'} aria-label={panel === 'add' ? 'Number to add' : 'Number to transfer to'}
            value={number} onChange={(e) => setNumber(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') move(); }} />
          <button className="btn" onClick={move}>{panel === 'add' ? 'Add' : 'Transfer'}</button>
        </div>
        {team.length > 0 && (
          <div className="max-h-40 overflow-auto rounded-[10px] shadow-[0_0_0_1px_var(--color-line)]" aria-label="Teammates">
            {team.map((a) => (
              <button key={a.id} className="flex w-full cursor-pointer items-center gap-2.5 px-3 py-2 text-left hover:bg-canvas" onClick={() => moveTo(a)}>
                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-tint text-[11px] font-semibold text-accent">{initials(a.name)}</span>
                <span className="truncate font-medium">{a.name}</span>
              </button>
            ))}
          </div>
        )}
        </>
      )}
      <div className="sticky bottom-0 -mb-5 grid place-items-center bg-card pt-1 pb-4"><Round big turned icon="phone" label="Hang up" look={RED} onClick={() => run(hangUp(), 'Hang up here')} /></div>
    </div>
  );
}

export function Softphone() {
  const { openDrawer } = usePhone();
  const idle = usePhoneState((s) => !(s.matches('ringing') || s.matches('answering') || s.matches('dialing') || s.matches('live')));
  return (
    <section className="card max-h-full shrink-0 overflow-y-auto" aria-label="Phone">
      <div className="px-5 pt-4"><Title icon="phone" text="Phone"><button className="h-7 cursor-pointer rounded-full bg-canvas px-3 text-[12px] font-semibold whitespace-nowrap hover:bg-tint" onClick={() => openDrawer()}>CTM phone</button><StatusMenu /></Title></div>
      {idle ? <><Today /><DialPad /></> : <OnCall />}
    </section>
  );
}
