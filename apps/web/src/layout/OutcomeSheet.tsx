/** Asks for an outcome after a dialer call, or sets one from the list without a call. With no answer it saves itself after 30 seconds unless touched. */
import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { formatPhone, type CallState, type OutcomeResult } from '@npd/shared';
import { CallbackTime, useCallbackTime } from '../components/CallbackTime';
import { askForAlerts } from '../lib/alerts';
import { api } from '../lib/api';
import { mmss } from '../lib/format';
import { TONES } from '../lib/outcomeColors';
import { outcomesQuery, rulesQuery } from '../lib/queries';
import { meQuery } from '../lib/session';
import { useToast } from './toast';
import { useDialerState, usePhone, type Listed } from './PhoneProvider';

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
  const callId = listed ? (listed.edit?.id ?? listed.entryId ?? listed.phone) : dialed.callId;
  const [listSaving, setListSaving] = useState(false);
  const saving = dialerSaving || listSaving;
  const outcomes = useQuery(outcomesQuery).data ?? [];
  const rules = useQuery(rulesQuery).data;
  const autoSave = useSuspenseQuery(meQuery).data?.outcomeAutoSaveSeconds ?? rules?.outcomeAutoSaveSeconds ?? 30;
  const answered = !!wrap?.answered || markedAnswered;
  const noAnswer = outcomes.find((o) => o.autoSave);

  const [pick, setPick] = useState('');
  const [notes, setNotes] = useState('');
  const [paymentDate, setPaymentDate] = useState('');
  const [nextDraft, setNextDraft] = useState('');
  const [touched, setTouched] = useState(false);
  const [talk, setTalk] = useState(0);
  const [left, setLeft] = useState(0);
  const time = useCallbackTime(target?.phone);
  const resetTime = time.reset;
  const notesRef = useRef<HTMLTextAreaElement>(null);

  // A fresh sheet for each call.
  useEffect(() => {
    if (!open || !callId) return;
    setPick(listed?.edit?.outcomeId ?? (answered || listed ? '' : (noAnswer?.id ?? '')));
    setNotes('');
    setPaymentDate(listed?.edit?.paymentDate ?? '');
    setNextDraft(listed?.edit?.nextDraft ?? '');
    setTouched(false);
    setTalk(wrap?.talkSeconds ?? 0);
    resetTime();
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
  /** The payment that was missed is or will be paid, and the regular draft often moves to another day. */
  const fixes = !!chosen && (chosen.needsPaymentDate || chosen.movesTo === 'converted');
  const counting = afterCall && !saving && !touched && !!noAnswer && pick === noAnswer.id;

  const cancel = () => (listed ? setOutcomeFor(null) : dialer.send({ type: 'CANCEL_OUTCOME' }));
  async function saveListed({ entryId, name, phone, edit, onSaved }: Listed, body: object) {
    setListSaving(true);
    try {
      if (edit) {
        await api(`/results/${edit.id}`, { method: 'PATCH', body });
        setOutcomeFor(null);
        refresh();
        toast('Outcome changed');
        return setListSaving(false);
      }
      const { action } = await api<OutcomeResult>(entryId ? `/entries/${entryId}/outcome` : `/clients/${phone}/outcome`, { method: 'POST', body: { ...body, name } });
      const id = entryId ?? (dialed.target?.phone === phone ? dialed.target.entryId : '');
      dialer.send({ type: 'OUTCOME_SET', entryId: id, action });
      onSaved?.(action);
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
      if (!time.at || time.at.getTime() < Date.now() - 60_000) return toast('Pick a time in the future');
      askForAlerts();
      callbackAt = time.at.toISOString();
    }
    if (chosen.needsPaymentDate && !paymentDate) return toast('Pick the date of the back payment');
    const outcome = { outcomeId: chosen.id, notes, callbackAt, paymentDate: chosen.needsPaymentDate ? paymentDate : undefined, nextDraft: (fixes && nextDraft) || undefined };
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
  const title = listed?.edit ? 'Edit outcome' : listed ? 'Set outcome' : 'How did the call go?';
  const touch = () => setTouched(true);
  const setOutcome = (id: string) => {
    touch();
    setPick(id);
  };
  return (
    <div className="fixed inset-0 z-30 grid place-items-center bg-navy-2/45 backdrop-blur-[3px]" onPointerDown={touch}>
      <div role="dialog" aria-label={title} className="w-[600px] max-w-[95vw] rounded-2xl bg-white shadow-pop"
        onKeyDown={(e) => {
          if (e.target instanceof HTMLOptionElement) return; // choosing from a menu
          if (e.key === 'Escape') return cancel();
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            return save();
          }
          const n = Number(e.key);
          if (!(e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLInputElement) && n >= 1 && n <= 9 && outcomes[n - 1]) setOutcome(outcomes[n - 1]!.id);
        }}>
        <div className="border-b border-line px-5 py-4">
          <div className="text-[16px] font-semibold">{title}</div>
          <div className="mt-0.5 font-mono text-ink-2">{[target.name, formatPhone(target.phone), !listed && mmss(talk)].filter(Boolean).join(' · ')}</div>
        </div>
        <div className="flex flex-col gap-3 px-5 py-4">
          <div className="grid grid-cols-3 gap-2">
            {outcomes.map((o, i) => (
              <button key={o.id} aria-pressed={o.id === pick} onClick={() => setOutcome(o.id)}
                className={`flex h-10 cursor-pointer items-center justify-between rounded-[9px] px-3 text-left font-medium ${o.id === pick
                  ? `shadow-[inset_0_0_0_2px_rgb(22_32_51/0.35)] ${o.color ? TONES[o.color].strong : 'bg-[#dbe8f8]'}`
                  : `shadow-[inset_0_0_0_1px_var(--color-line)] ${o.color ? TONES[o.color].soft : 'hover:bg-canvas'}`}`}>
                {o.name}{i < 9 && <kbd className="font-mono text-[11px] opacity-60">{i + 1}</kbd>}
              </button>
            ))}
          </div>
          {chosen?.needsCallbackTime && <CallbackTime time={time} zone={target.timezone} />}
          {fixes && (
            <div className="grid grid-cols-2 gap-3 font-medium">
              {chosen.needsPaymentDate && <label>Back payment<input type="date" className="field mt-1" value={paymentDate} onChange={(e) => { touch(); setPaymentDate(e.target.value); }} /></label>}
              <label>New draft date, if it changes<input type="date" className="field mt-1" value={nextDraft} onChange={(e) => { touch(); setNextDraft(e.target.value); }} /></label>
            </div>
          )}
          <textarea ref={notesRef} className="field h-24 resize-none py-2" placeholder="What happened, next steps, payment details…" aria-label="Notes"
            value={notes} onChange={(e) => { touch(); setNotes(e.target.value); }} />
          {notice && !listed && <p className="text-bad">{notice}</p>}
        </div>
        <div className="flex items-center gap-2 border-t border-line px-5 py-3">
          <span className="flex-1 text-ink-2" data-testid="countdown">{left ? `${noAnswer?.name}: saving that in ${left}s. Click anything to stop the timer.` : ''}</span>
          <button className="btn" onClick={cancel}>{!listed && dialed.running ? 'Skip' : 'Cancel'}</button>
          <button className="btn-primary" disabled={saving} onClick={save}>{listed ? 'Save' : 'Save & continue'}</button>
        </div>
      </div>
    </div>
  );
}
