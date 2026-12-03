import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { formatPhone, normalizePhone } from '@npd/shared';
import { ClientDetails } from '../components/ClientDetails';
import { ScheduleCallback } from '../components/ScheduleCallback';
import { useTitle } from '../layout/AppLayout';
import { usePhone, usePhoneState } from '../layout/PhoneProvider';
import { initials } from '../lib/format';
import { campaignsQuery, clientQuery, tldQuery } from '../lib/queries';

/** A client's file, opened from search, Recent activity or an answered call. */
export function ClientPage() {
  const phone = normalizePhone(useParams({ from: '/app/clients/$phone' }).phone) ?? '';
  const file = useQuery(clientQuery(phone)).data;
  const tld = useQuery(tldQuery(phone)).data;
  const { callNumber, dialerCampaign } = usePhone();
  const campaign = useQuery(campaignsQuery).data?.find((c) => c.id === dialerCampaign);
  const ready = usePhoneState((s) => s.matches('ready'));
  const name = (tld?.state === 'found' && tld.client.name) || file?.client?.name || formatPhone(phone);
  useTitle(name);
  if (!phone) return <p className="text-ink-2">That isn't a 10-digit phone number.</p>;
  return (
    <div className="flex h-full min-h-0 flex-col gap-3.5">
      <div className="card flex items-center gap-3.5 bg-pane p-[18px]">
        <div className="grid size-[52px] shrink-0 place-items-center rounded-full bg-navy text-[17px] font-semibold text-white">{initials(name)}</div>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[17px] font-semibold" data-testid="client-name">{name}</h2>
          <div className="mt-0.5 font-mono text-ink-2">{formatPhone(phone)}</div>
        </div>
        {campaign && <Link to="/campaigns/$id" params={{ id: campaign.id }} className="btn">Back to {campaign.name}</Link>}
        {!file?.dnc && <ScheduleCallback client={{ name: (tld?.state === 'found' && tld.client.name) || file?.client?.name || '', phone }} />}
        <button className="btn-primary" disabled={!ready || file?.dnc} title={file?.dnc ? 'On the Do Not Call list' : undefined} onClick={() => callNumber(phone)}>Call</button>
      </div>
      <ClientDetails key={phone} phone={phone} />
    </div>
  );
}
