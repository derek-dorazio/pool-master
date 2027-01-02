import { displayString } from '@poolmaster/contract/display-strings';
import { useMemo } from 'react';
import { useLocation } from 'react-router';
import { actionOf, Notice } from '@/features/shared/ui';
import { eventPageCopy, eventPageOfferCopy } from './event-page-copy';
import { buildStartDestination, parseStartRequest, type StartRequest } from './start-path';
import { useEventPageAtAnyAddressQuery } from './use-event-pages-query';

/**
 * The card a league's home shows when an event page's start (#1008) lands there before the
 * contest can be made: when it opens, and that the "Ready for contests" email will say so. Once
 * the offer is open, it offers the setup instead. Nothing without a start in the address.
 */
export function OpensSoonCard({ leagueCode }: { leagueCode: string }) {
  const location = useLocation();
  const request = useMemo(() => parseStartRequest(location.search), [location.search]);
  return request === null ? null : <StartedOfferCard leagueCode={leagueCode} request={request} />;
}

/** The card for the offer a start named. Nothing until the page is read, or when the offer is no longer on it. */
function StartedOfferCard({ leagueCode, request }: { leagueCode: string; request: StartRequest }) {
  const page = useEventPageAtAnyAddressQuery(request).data?.eventPage;
  const offer = page?.offers.find((candidate) => candidate.template.id === request.templateId);
  if (!page || !offer) return null;
  const copy = eventPageCopy(page);
  const offerCopy = eventPageOfferCopy(copy, offer);

  return offer.setUpRefusal === null ? (
    <Notice
      action={actionOf.goes({ label: displayString('page.eventPages.opensSoonSetUp', { contestType: offerCopy.contestTypeName }), testId: 'league-opens-soon-set-up', to: buildStartDestination(leagueCode, request, offer) })}
      data-testid="league-opens-soon"
      title={displayString('page.eventPages.opensSoonOpenTitle', { name: copy.name })}
      tone="info"
    />
  ) : (
    <Notice data-testid="league-opens-soon" title={displayString('page.eventPages.opensSoonNotYetTitle', { name: copy.name, when: offerCopy.opensWhen })} tone="info">
      {displayString('page.eventPages.opensSoonEmailYou', { contestType: offerCopy.contestTypeName })}
    </Notice>
  );
}
