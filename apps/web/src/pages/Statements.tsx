import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { addDays, formatCents, formatPhone, statementOf, STATEMENT_CARRIER, weekOf, type StatementLine } from '@npd/shared';
import { Title } from '../components/Title';
import { api } from '../lib/api';
import { dayOf, monthDay, myTimeZone } from '../lib/format';

const KINDS = { deal: 'New deals', saved: 'Payments fixed', back: 'Taken back' };
const top = 'grid w-full grid-cols-[1.2fr_1.4fr_repeat(4,1fr)] items-center gap-3 px-4 text-left';
const list = 'grid grid-cols-[1.2fr_1fr_1.8fr_.7fr_.8fr] items-center gap-3 px-4';
const sum = (lines: StatementLine[]) => lines.reduce((n, l) => n + (l.cents ?? 0), 0);
const shown = (date: string) => `${new Date(`${date}T00:00`).toLocaleDateString([], { weekday: 'long' })}, ${monthDay(date)}`;

/** What the carrier's two statements a week should come to. */
export function Statements() {
  const today = dayOf(new Date());
  const [week, setWeek] = useState(() => addDays(weekOf(today), -7));
  const [picked, setPicked] = useState(() => statementOf(today));
  const until = addDays(week, 27);
  const query = useQuery({
    queryKey: ['deals', 'statements', week],
    queryFn: () => api<StatementLine[]>(`/statements?${new URLSearchParams({ since: week, until, timeZone: myTimeZone() })}`),
    placeholderData: keepPreviousData,
  });
  if (!query.data) return <p className={query.error ? 'text-bad' : 'text-ink-3'}>{query.error?.message ?? 'Loading…'}</p>;
  const on = (date: string) => query.data.filter((l) => l.statement === date);
  const move = (days: number) => {
    setWeek(addDays(week, days));
    setPicked(addDays(week, days));
  };
  return (
    <>
      <div className="card shrink-0 overflow-hidden">
        <div className="px-4 py-3">
          <Title icon="dollar" text={`Expected ${STATEMENT_CARRIER} statements`}>
            <button className="btn h-8" onClick={() => move(-28)}>Earlier</button>
            <button className="btn h-8" onClick={() => move(28)}>Later</button>
          </Title>
        </div>
        <div className={`${top} table-head`}><span>Statement</span><span>Payments from</span>{Object.values(KINDS).map((k) => <span key={k} className="text-right">{k}</span>)}<span className="text-right">Expected</span></div>
        {[0, 7, 14, 21].flatMap((n) => [addDays(week, n), addDays(week, n + 3)]).map((date) => {
          const lines = on(date);
          const monday = weekOf(date) === date;
          return (
            <button key={date} data-testid="statement-row" aria-pressed={picked === date} onClick={() => setPicked(date)}
              className={`${top} h-10 cursor-pointer border-b border-line ${picked === date ? 'bg-tint' : 'hover:bg-pane'} ${date < today ? 'text-ink-2' : ''}`}>
              <b className="font-semibold">{shown(date)}</b><span className="text-ink-2">{monthDay(addDays(date, -4))} to {monthDay(addDays(date, monday ? -2 : -1))}</span>
              {Object.keys(KINDS).map((k) => <span key={k} className="text-right font-mono">{formatCents(sum(lines.filter((l) => l.kind === k)))}</span>)}
              <b className="text-right font-mono font-semibold">{formatCents(sum(lines))}</b>
            </button>
          );
        })}
      </div>
      <div className="card flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className={`${list} table-head shrink-0`}><span>{shown(picked)}</span><span>Kind</span><span>Policy or campaign</span><span>Date</span><span className="text-right">Commission</span></div>
        <div className="min-h-0 flex-1 overflow-auto">
          {!on(picked).length && <p className="p-4 text-ink-3">Nothing on this statement yet.</p>}
          {on(picked).map((l, i) => (
            <div key={i} data-testid="statement-line" className={`${list} h-10 border-b border-line`}>
              <b className="truncate font-semibold" title={l.phone ? formatPhone(l.phone) : undefined}>{l.client}</b><span>{KINDS[l.kind]}</span><span className="truncate text-ink-2">{l.detail}</span><span>{monthDay(l.date)}</span>
              <span className={`text-right font-mono ${l.kind === 'back' ? 'text-bad' : ''}`}>{l.cents === null ? '–' : formatCents(l.cents)}</span>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
