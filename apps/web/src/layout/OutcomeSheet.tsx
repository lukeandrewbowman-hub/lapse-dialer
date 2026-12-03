/** Asks for an outcome after a dialer call, or sets one from the list without a call. With no answer it saves itself after 30 seconds unless touched. */
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { formatPhone, hourLabel, timeIn, withinCallingHours, type CallState, type OutcomeResult } from '@npd/shared';
import { api } from '../lib/api';
import { mmss } from '../lib/format';
import { outcomesQuery, rulesQuery } from '../lib/queries';
import { useToast } from './toast';
import { useDialerState, usePhone, type Listed } from './PhoneProvider';

function callbackDays() {
  const now = new Date();
  return Array.from({ length: 14 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    return { value: d.toDateString(), label: i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) };
  });
}
const TIMES = Array.from({ length: 26 }, (_, i) => 8 * 60 + i * 30).map((m) => ({
  value: m,
  label: new Date(2000, 0, 1, 0, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
}));
const roundUp = (d: Date) => Math.min(20 * 60 + 30, Math.max(8 * 60, Math.ceil((d.getHours() * 60 + d.getMinutes()) / 30) * 30));

export function OutcomeSheet() {
  const { dialer, outcomeFor, setOutcomeFor, refresh } = usePhone();
  const toast = useToast();
  const afterCall = useDialerState((s) => s.matches('wrapUp') || s.matches('saving'));
  const dialerSaving = useDialerState((s) => s.matches('saving'));
  const dialed = useDialerState((s) => s.context);
  const { wrap, notice, markedAnswered } = dialed;
  const listed = afterCall ? null : outcomeFor;
  const open = afterCall || !!listed;
  const target = listed ?? dialed.target;
  const callId = listed ? listed.entryId : dialed.callId;
  const [listSaving, setListSaving] = useState(false);
  const saving = dialerSaving || listSaving;
  const outcomes = useQuery(outcomesQuery).data ?? [];
  const rules = useQuery(rulesQuery).data;
  const autoSave = rules?.outcomeAutoSaveSeconds ?? 30;
  const answered = !!wrap?.answered || markedAnswered;
  const noAnswer = outcomes.find((o) => o.autoSave);

  const [pick, setPick] = useState('');
  const [notes, setNotes] = useState('');
  const [touched, setTouched] = useState(false);
  const [talk, setTalk] = useState(0);
  const [left, setLeft] = useState(0);
  const days = useMemo(callbackDays, [open]);
  const later = new Date(Date.now() + 3_600_000);
  const [day, setDay] = useState(later.toDateString());
  const [minute, setMinute] = useState(roundUp(later));
  const notesRef = useRef<HTMLTextAreaElement>(null);

  // A fresh sheet for each call.
  useEffect(() => {
    if (!open || !callId) return;
    setPick(answered || listed ? '' : (noAnswer?.id ?? ''));
    setNotes('');
    setTouched(false);
    setTalk(wrap?.talkSeconds ?? 0);
    const soon = new Date(Date.now() + 3_600_000);
    setDay(soon.toDateString());
    setMinute(roundUp(soon));
    setTimeout(() => notesRef.current?.focus({ preventScroll: true }), 50);
  }, [open, callId]);

  // CTM's own talk time arrives a little later: correct the suggestion if the agent hasn't acted yet.
  useEffect(() => {
    if (!afterCall || !callId || touched || markedAnswered) return;
    const poll = setInterval(async () => {
      const state = await api<CallState>(`/calls/${callId}`).catch(() => null);
      if (!state?.synced) return;
      clearInterval(poll);
      setTalk(state.talkSeconds ?? 0);
      setPick((current) => (state.answered ? (current === noAnswer?.id ? '' : current) : (noAnswer?.id ?? current)));
    }, 3000);
    const stop = setTimeout(() => clearInterval(poll), 60_000);
    return () => {
      clearInterval(poll);
      clearTimeout(stop);
    };
  }, [afterCall, callId, touched, markedAnswered, noAnswer?.id]);

  const chosen = outcomes.find((o) => o.id === pick);
  const counting = afterCall && !saving && !touched && !!noAnswer && pick === noAnswer.id;

  const callbackTime = new Date(day);
  callbackTime.setHours(Math.floor(minute / 60), minute % 60, 0, 0);
  const zone = target?.timezone;
  const tooEarlyOrLate = !!zone && !!rules && !withinCallingHours(zone, callbackTime, rules.callingHours);

  const cancel = () => (listed ? setOutcomeFor(null) : dialer.send({ type: 'CANCEL_OUTCOME' }));
  async function saveListed({ entryId, onSaved }: Listed, body: object) {
    setListSaving(true);
    try {
      const { action } = await api<OutcomeResult>(`/entries/${entryId}/outcome`, { method: 'POST', body });
      dialer.send({ type: 'OUTCOME_SET', entryId, action });
      onSaved(action);
      setOutcomeFor(null);
      refresh();
      toast('Outcome saved');
    } catch (e) {
      toast((e as Error).message);
    }
    setListSaving(false);
  }
  function save() {
    if (saving) return;
    if (!chosen) return toast('Pick an outcome first');
    let callbackAt: string | undefined;
    if (chosen.needsCallbackTime) {
      const d = callbackTime;
      if (d.getTime() < Date.now() - 60_000) return toast('Pick a time in the future');
      callbackAt = d.toISOString();
    }
    const outcome = { outcomeId: chosen.id, notes, callbackAt };
    if (listed) void saveListed(listed, outcome);
    else dialer.send({ type: 'SAVE', outcome });
  }
  const saveRef = useRef(save);
  saveRef.current = save;

  useEffect(() => {
    if (!counting) return setLeft(0);
    setLeft(autoSave);
    const t = setInterval(() => setLeft((n) => {
      if (n <= 1) {
        clearInterval(t);
        saveRef.current();
        return 0;
      }
      return n - 1;
    }), 1000);
    return () => clearInterval(t);
  }, [counting, autoSave]);

  if (!open || !target) return null;
  const touch = () => setTouched(true);
  const setOutcome = (id: string) => {
    touch();
    setPick(id);
  };
  return (
    <div className="fixed inset-0 z-30 grid place-items-center bg-[rgb(12_32_64/0.35)]" onPointerDown={touch}>
      <div role="dialog" aria-label={listed ? 'Set outcome' : 'How did the call go?'} className="w-[600px] max-w-[95vw] rounded-2xl bg-white shadow-[0_30px_80px_rgb(12_32_64/0.25)]"
        onKeyDown={(e) => {
          if (e.key === 'Escape') return cancel();
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            return save();
          }
          const n = Number(e.key);
          if (!(e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) && n >= 1 && n <= 9 && outcomes[n - 1]) setOutcome(outcomes[n - 1]!.id);
        }}>
        <div className="border-b border-line px-5 py-4">
          <div className="text-[16px] font-semibold">{listed ? 'Set outcome' : 'How did the call go?'}</div>
          <div className="mt-0.5 font-mono text-ink-2">{target.name} · {formatPhone(target.phone)}{!listed && ` · ${mmss(talk)}`}</div>
        </div>
        <div className="flex flex-col gap-3 px-5 py-4">
          <div className="grid grid-cols-3 gap-2">
            {outcomes.map((o, i) => (
              <button key={o.id} aria-pressed={o.id === pick} onClick={() => setOutcome(o.id)}
                className={`flex h-10 cursor-pointer items-center justify-between rounded-[9px] px-3 text-left font-medium shadow-[inset_0_0_0_1px_var(--color-line)] ${o.id === pick ? 'bg-[#eef4fd] shadow-[inset_0_0_0_1.5px_#0f56a8]' : 'hover:bg-canvas'}`}>
                {o.name}<kbd className="font-mono text-[11px] text-ink-3">{i + 1}</kbd>
              </button>
            ))}
          </div>
          {chosen?.needsCallbackTime && (
            <div className="grid grid-cols-[1fr_1fr_auto_auto] gap-2">
              <select className="field" aria-label="Callback date" value={day} onChange={(e) => setDay(e.target.value)}>
                {days.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
              </select>
              <select className="field" aria-label="Callback time" value={minute} onChange={(e) => setMinute(Number(e.target.value))}>
                {TIMES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
              <button className="btn" onClick={() => { const d = new Date(Date.now() + 3_600_000); setDay(d.toDateString()); setMinute(roundUp(d)); }}>In 1 hour</button>
              <button className="btn" onClick={() => { const d = new Date(Date.now() + 864e5); setDay(d.toDateString()); setMinute(9 * 60); }}>Tomorrow 9 AM</button>
              {zone && (
                <p className={`col-span-4 ${tooEarlyOrLate ? 'text-bad' : 'text-ink-2'}`}>
                  {timeIn(zone, callbackTime)} for the client.{tooEarlyOrLate && rules ? ` Calls are allowed ${hourLabel(rules.callingHours.start)}–${hourLabel(rules.callingHours.end)} their time.` : ''}
                </p>
              )}
            </div>
          )}
          <textarea ref={notesRef} className="field h-24 resize-none py-2" placeholder="What happened, next steps, payment details…" aria-label="Notes"
            value={notes} onChange={(e) => { touch(); setNotes(e.target.value); }} />
          {notice && !listed && <p className="text-bad">{notice}</p>}
        </div>
        <div className="flex items-center gap-2 border-t border-line px-5 py-3">
          <span className="flex-1 text-ink-2" data-testid="countdown">{left ? `${noAnswer?.name}: saving that in ${left}s. Click anything to stop the timer.` : ''}</span>
          <button className="btn" onClick={cancel}>Cancel</button>
          <button className="btn-primary" disabled={saving} onClick={save}>{listed ? 'Save' : 'Save & continue'}</button>
        </div>
      </div>
    </div>
  );
}
