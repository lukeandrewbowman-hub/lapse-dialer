/** Asks for an outcome after a dialer call, or sets one from the list without a call. With no answer it saves itself after 30 seconds unless touched. */
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { formatPhone, type CallState, type ChosenPolicy, type OutcomeResult } from '@npd/shared';
import { CallbackTime, useCallbackTime } from '../components/CallbackTime';
import { DealPolicies, type DealPolicy } from '../components/DealPolicies';
import { PaidPolicies, usePaidPolicies } from '../components/PaidPolicies';
import { askForAlerts } from '../lib/alerts';
import { api } from '../lib/api';
import { celebrate } from '../lib/celebrate';
import { dayOf, mmss } from '../lib/format';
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
  /** The day of each payment. The first is today's unless it's postdated. */
  const [payments, setPayments] = useState<string[]>([]);
  const [nextDraft, setNextDraft] = useState('');
  /** Null until someone changes what we assume. */
  const [policies, setPolicies] = useState<ChosenPolicy[] | null>(null);
  const [state, setState] = useState('');
  const [dealt, setDealt] = useState<DealPolicy[]>([]);
  const queryClient = useQueryClient();
  const [touched, setTouched] = useState(false);
  const [talk, setTalk] = useState(0);
  const [left, setLeft] = useState(0);
  const time = useCallbackTime(target?.phone, undefined, listed?.edit?.userId);
  const notesRef = useRef<HTMLTextAreaElement>(null);

  // A fresh sheet for each call.
  useEffect(() => {
    if (!open || !callId) return;
    setPick(listed?.edit?.outcomeId ?? listed?.pick ?? (answered || listed ? '' : (noAnswer?.id ?? '')));
    setNotes('');
    setPayments(listed?.edit?.payments.length ? listed.edit.payments : [dayOf(new Date())]);
    setNextDraft(listed?.edit?.nextDraft ?? '');
    setPolicies(listed?.edit?.payments.length || listed?.edit?.policies.length ? listed.edit.policies : null);
    setState('');
    setDealt([]);
    setTouched(false);
    setTalk(wrap?.talkSeconds ?? 0);
    time.setAgent('');
    time.reset();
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
  const saves = chosen?.movesTo === 'converted' && chosen.needsPaymentDate;
  const about = usePaidPolicies(target?.phone ?? '', open);
  const paidFor = policies ?? about.usual;
  const today = dayOf(new Date());
  const setPayment = (i: number, date: string) => setPayments(payments.map((d, n) => (n === i ? date : d)));
  const counting = afterCall && !saving && !touched && !!noAnswer && pick === noAnswer.id;

  const cancel = () => (listed ? setOutcomeFor(null) : dialer.send({ type: 'CANCEL_OUTCOME' }));
  async function saveListed({ entryId, name, phone, edit, pick: added, onSaved }: Listed, body: object) {
    setListSaving(true);
    try {
      if (edit) {
        await api(`/results/${edit.id}`, { method: 'PATCH', body });
        setOutcomeFor(null);
        refresh();
        toast('Outcome changed');
        return setListSaving(false);
      }
      const { action } = await api<OutcomeResult>(entryId ? `/entries/${entryId}/outcome` : `/clients/${phone}/outcome`, { method: 'POST', body: { ...body, name: name || about.name, ...(added && { extra: true }) } });
      const id = entryId ?? (dialed.target?.phone === phone ? dialed.target.entryId : '');
      dialer.send({ type: 'OUTCOME_SET', entryId: id, action });
      onSaved?.(action);
      setOutcomeFor(null);
      refresh();
      if (chosen?.needsPaymentDate) celebrate();
      toast(chosen?.needsPaymentDate ? `${chosen.name}! Great work` : 'Outcome saved');
    } catch (e) {
      toast((e as Error).message);
    }
    setListSaving(false);
  }
  /** Logs the policies as a new deal, before the outcome. False when it couldn't. */
  async function logDeal(): Promise<boolean> {
    if (!dealt.length) return toast('Pick the policies'), false;
    if (dealt.some((p) => !p.productId || !p.premiumCents)) return toast('Pick a product and premium for each policy'), false;
    setListSaving(true);
    try {
      await api('/deals', {
        method: 'POST',
        body: {
          client: target!.name || about.name || 'Client', phone: target!.phone, state: state || about.state || null, soldOn: today, underwriting: false,
          notes, reinstated: /reinstat/i.test(chosen!.name), policies: dealt.map(({ productId, premiumCents }) => ({ productId, premiumCents })), removed: [],
        },
      });
      for (const key of ['deals', 'pay', 'dashboard']) void queryClient.invalidateQueries({ queryKey: [key] });
      celebrate();
      toast(`${chosen!.name}: deal logged`);
      return true;
    } catch (e) {
      toast((e as Error).message);
      return false;
    } finally {
      setListSaving(false);
    }
  }
  async function save() {
    if (saving) return;
    if (!chosen) return toast('Pick an outcome first');
    // Editing an outcome later doesn't log the deal again: that is changed on Deals.
    if (chosen.logsDeal && !listed?.edit && !(await logDeal())) return;
    let callbackAt: string | undefined;
    if (chosen.needsCallbackTime) {
      if (!time.at || time.at.getTime() < Date.now() - 60_000) return toast('Pick a time in the future');
      askForAlerts();
      callbackAt = time.at.toISOString();
    }
    if (chosen.needsPaymentDate && payments.includes('')) return toast('Pick the date of each payment');
    if (saves && paidFor.some((p) => !p.premiumCents)) return toast('Enter what each policy costs a month');
    const outcome = { outcomeId: chosen.id, notes, callbackAt, ...(callbackAt && { callbackFor: time.agent }), ...(chosen.needsPaymentDate && { payments, nextDraft: nextDraft || undefined }), ...(saves && { policies: paidFor, state: state || about.state || undefined }) };
    if (listed) void saveListed(listed, outcome);
    else {
      dialer.send({ type: 'SAVE', outcome });
      if (chosen.needsPaymentDate) celebrate();
    }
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
      <div role="dialog" aria-label={title} className="flex max-h-[95vh] w-[640px] max-w-[95vw] flex-col rounded-2xl bg-card shadow-pop"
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
          <div className="mt-0.5 font-mono text-ink-2">{[target.name || about.name, formatPhone(target.phone), about.state, !listed && mmss(talk)].filter(Boolean).join(' · ')}</div>
        </div>
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 py-4">
          <div className="grid grid-cols-3 gap-2">
            {outcomes.map((o, i) => (
              <button key={o.id} aria-pressed={o.id === pick} onClick={() => setOutcome(o.id)}
                className={`flex h-10 cursor-pointer items-center justify-between rounded-[9px] px-3 text-left font-medium ${o.id === pick
                  ? `shadow-[inset_0_0_0_2px_rgb(22_32_51/0.35)] ${o.color ? TONES[o.color].strong : 'bg-soft-blue'}`
                  : `shadow-[inset_0_0_0_1px_var(--color-line)] ${o.color ? TONES[o.color].soft : 'hover:bg-canvas'}`}`}>
                {o.name}{i < 9 && <kbd className="font-mono text-[11px] opacity-60">{i + 1}</kbd>}
              </button>
            ))}
          </div>
          {chosen?.needsCallbackTime && <CallbackTime time={time} zone={target.timezone} />}
          {chosen?.logsDeal && !listed?.edit && <DealPolicies known={about.known} value={dealt} onChange={(list) => { touch(); setDealt(list); }} state={state || about.state} setState={setState} />}
          {saves && <PaidPolicies known={about.known} value={paidFor} onChange={(list) => { touch(); setPolicies(list); }} state={state || about.state} setState={setState} />}
          {chosen?.needsPaymentDate && (
            <div className="grid grid-cols-2 gap-x-3 gap-y-2 font-medium">
              <div className="flex flex-col gap-2">Payment
                <div className="flex gap-2">
                  {([['Pay today', payments[0] === today, today], ['Postdate', payments[0] !== today, '']] as const).map(([text, on, date]) => (
                    <button key={text} type="button" aria-pressed={on} className={`h-10 flex-1 ${on ? 'btn-primary' : 'btn'}`} onClick={() => { if (!on) setPayment(0, date); }}>{text}</button>
                  ))}
                </div>
                {payments.map((date, i) => (i > 0 || date !== today) && (
                  <div key={i} className="flex gap-2">
                    <input type="date" className="field" aria-label={i ? `Payment ${i + 1}` : 'Payment date'} value={date} onChange={(e) => { touch(); setPayment(i, e.target.value); }} />
                    {i > 0 && <button type="button" className="btn px-3" aria-label={`Remove payment ${i + 1}`} onClick={() => setPayments(payments.filter((_, n) => n !== i))}>✕</button>}
                  </div>
                ))}
                <button type="button" className="cursor-pointer self-start text-accent hover:underline" onClick={() => setPayments([...payments, ''])}>+ Add another payment</button>
              </div>
              <label className="flex flex-col gap-2 self-start">New draft date, if it changes<input type="date" className="field" value={nextDraft} onChange={(e) => { touch(); setNextDraft(e.target.value); }} /></label>
            </div>
          )}
          <textarea ref={notesRef} className="field h-20 shrink-0 resize-none py-2" placeholder="What happened, next steps, payment details…" aria-label="Notes"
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
