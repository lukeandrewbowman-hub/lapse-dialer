import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { formatPhone, normalizePhone } from '@npd/shared';
import { ClientDetails } from '../components/ClientDetails';
import { Icon } from '../components/Icon';
import { ScheduleCallback } from '../components/ScheduleCallback';
import { useTitle } from '../layout/AppLayout';
import { useOnScreen, usePhone, usePhoneState } from '../layout/PhoneProvider';
import { useToast } from '../layout/toast';
import { api } from '../lib/api';
import { initials } from '../lib/format';
import { campaignsQuery, clientQuery, tldQuery } from '../lib/queries';

function More({ phone, name }: { phone: string; name: string }) {
  const [open, setOpen] = useState(false);
  const client = useQueryClient();
  const toast = useToast();
  const block = useMutation({
    mutationFn: () => api('/dnc', { method: 'POST', body: { phones: [phone], reason: '' } }),
    onSuccess: () => {
      for (const key of ['dnc', 'entries', 'client', 'callbacks']) void client.invalidateQueries({ queryKey: [key] });
      toast('Added to the Do Not Call list');
    },
    onError: (e) => toast(e.message),
  });
  return (
    <div className="relative" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
      <button className="btn size-11 rounded-full px-0" aria-label="More" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="more" /></button>
      {open && (
        <div className="absolute top-13 right-0 z-20 rounded-xl bg-card p-1.5 shadow-pop">
          <button className="flex cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 whitespace-nowrap text-bad hover:bg-canvas" onClick={() => {
            setOpen(false);
            if (confirm(`Add ${name} to the Do Not Call list? Only an admin can take them off.`)) block.mutate();
          }}><Icon name="block" />Add to Do Not Call</button>
        </div>
      )}
    </div>
  );
}

/** A client's file, opened from search, Recent activity or an answered call. */
export function ClientPage() {
  const phone = normalizePhone(useParams({ from: '/app/clients/$phone' }).phone) ?? '';
  const file = useQuery(clientQuery(phone)).data;
  const tld = useQuery(tldQuery(phone)).data;
  const { callNumber, dialerCampaign, setOutcomeFor } = usePhone();
  const campaign = useQuery(campaignsQuery).data?.find((c) => c.id === dialerCampaign);
  const ready = usePhoneState((s) => s.matches('ready'));
  const known = (tld?.state === 'found' && tld.client.name) || file?.client?.name || '';
  const name = known || formatPhone(phone);
  useOnScreen(known, file?.dnc ? '' : phone);
  useTitle(campaign ? `Back to ${campaign.name}` : 'Back to home', campaign?.id ?? '');
  if (!phone) return <p className="text-ink-2">That isn't a 10-digit phone number.</p>;
  return (
    <div className="flex h-full min-h-0 flex-col gap-3.5">
      <div className={`card flex items-center gap-4 px-5 py-4 ${file?.dnc ? 'bg-soft-red' : ''}`}>
        <div className={`grid size-13 shrink-0 place-items-center rounded-full text-[18px] font-semibold text-white ${file?.dnc ? 'bg-bad' : 'bg-navy'}`}>{file?.dnc ? <Icon name="block" className="size-7" /> : initials(name)}</div>
        <div className="min-w-0 flex-1">
          <h2 className={`truncate text-[19px] leading-7 font-semibold tracking-[-0.015em] ${file?.dnc ? 'text-bad' : ''}`} data-testid="client-name">{name}</h2>
          <div className="mt-0.5 flex items-center gap-2 text-[14px]"><Icon name="phone" className="size-4" />{formatPhone(phone)}</div>
        </div>
        {file?.dnc ? <b className="rounded-xl bg-bad px-5 py-3 text-[15px] font-bold text-white">DO NOT CALL</b>
          : <button className="btn-primary h-12 rounded-xl px-8 text-[15px]" disabled={!ready} onClick={() => callNumber(phone)}><Icon name="phone" />Call</button>}
        {!file?.dnc && <>
          <button className="btn h-12 rounded-xl px-5" onClick={() => setOutcomeFor({ name: known, phone, timezone: null })}><Icon name="check" />Set outcome</button>
          <ScheduleCallback client={{ name: known, phone }} className="btn h-12 rounded-xl px-5" />
          <More phone={phone} name={name} />
        </>}
      </div>
      <ClientDetails key={phone} phone={phone} />
    </div>
  );
}
