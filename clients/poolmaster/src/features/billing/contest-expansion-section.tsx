import { displayString } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import {
  expandContestMutation,
  grantContestExpansionMutation,
  type ContestExpansionOffer,
  type ContestExpansionResponse,
} from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { Button, ErrorState, formatMoneyCents, formatNumber, FormField, Input, LoadingState, Notice, SectionBody, SectionCard, SectionNote, SectionRow, SectionRows, SectionStack, useDisplayPreferences, formText } from '@/features/shared/ui';
import type { ToastMessage } from '@/lib/toast-store';
import { contestExpansionReads, useContestExpansionQuery } from './use-contest-expansion-query';
import { paymentReads } from './use-payments-queries';
import { leagueContestReads } from '@/features/contests/use-league-contests-query';
import { contestReads } from '@/features/contests/use-contest-query';

/** What an expansion changes: the contest's cap wherever it shows, and the payments list. */
function expansionReads(path: { id: string; contestId: string }) {
  return [
    ...contestExpansionReads(path.id, path.contestId),
    ...contestReads(path.contestId),
    ...leagueContestReads(path.id),
    ...paymentReads(path.id),
  ];
}

function expandedToast(entriesPerContest: number, locale: string): ToastMessage {
  const entries = displayString('page.billing.expansionEntryCount', { count: entriesPerContest, n: formatNumber(entriesPerContest, locale) });
  return { title: displayString('page.billing.expansionSaved', { entries }), tone: 'success' };
}

const expandContestWrite = apiWrite(expandContestMutation, {
  invalidates: (_answer, request) => expansionReads(request.path),
  saved: (_answer, request, shown: { locale: string }) => expandedToast(request.body.entriesPerContest, shown.locale),
  log: { feature: 'contest-expansion-section', action: 'contest.expand' },
});

const grantExpansionWrite = apiWrite(grantContestExpansionMutation, {
  invalidates: (_answer, request) => expansionReads(request.path),
  saved: (_answer, request, shown: { locale: string }) => expandedToast(request.body.entriesPerContest, shown.locale),
  log: { feature: 'contest-expansion-section', action: 'contest.expansion.grant' },
});

/** "12 of 50", or "12, no limit". */
function describeEntries(state: ContestExpansionResponse, locale: string): string {
  return state.entriesPerContest === null
    ? displayString('page.billing.expansionEntriesNoLimit', { n: formatNumber(state.entryCount, locale) })
    : displayString('page.shared.countOf', { n: formatNumber(state.entryCount, locale), total: formatNumber(state.entriesPerContest, locale) });
}

/** What one band costs, as the commissioner reads it beside its button. */
function describeOfferPrice(offer: ContestExpansionOffer, paymentsEnabled: boolean, locale: string): string {
  return paymentsEnabled
    ? formatMoneyCents(offer.priceCents, locale)
    : displayString('page.billing.expansionFreeWhileOff', { price: formatMoneyCents(offer.priceCents, locale) });
}

/**
 * Commissioner tools › one contest › Entries (#987): how many entries the contest holds against
 * its cap, and the sizes it can be expanded to, from its creation until it stops taking entries.
 * While payments are off an expansion is free and applies at once; a root admin can also give
 * any size free, with a reason. Members never see this.
 */
export function ContestExpansionSection({
  leagueId,
  contestId,
  canGrant,
  isLeagueActive,
}: {
  leagueId: string;
  contestId: string;
  /** Root admins give expansions free. */
  canGrant: boolean;
  isLeagueActive: boolean;
}) {
  const { locale } = useDisplayPreferences();
  const expansionQuery = useContestExpansionQuery(leagueId, contestId);
  const expand = useWrite(expandContestWrite);

  if (expansionQuery.isLoading) {
    return (
      <SectionCard testId="contest-expansion" title={displayString('page.billing.contestExpansionEntries')}>
        <LoadingState body={displayString('page.billing.contestExpansionLoadingEntries')} size="inline" testId="contest-expansion-loading" />
      </SectionCard>
    );
  }
  if (!expansionQuery.data) {
    return (
      <SectionCard testId="contest-expansion" title={displayString('page.billing.contestExpansionEntries')}>
        <ErrorState
          body={extractErrorMessage(expansionQuery.error, { fallback: displayString('page.billing.contestExpansionWeCouldNot') })}
          onRetry={() => void expansionQuery.refetch()}
          size="inline"
          testId="contest-expansion-error"
        />
      </SectionCard>
    );
  }

  const state = expansionQuery.data;
  const isFull = state.entriesPerContest !== null && state.entryCount >= state.entriesPerContest;

  return (
    <SectionCard
      help={state.expandable
        ? displayString('page.billing.contestExpansionEveryEntryCounts')
        : displayString('page.billing.contestExpansionEveryEntryCounts2')}
      testId="contest-expansion"
      title={displayString('page.billing.contestExpansionEntries')}
    >
      <SectionStack>
        <SectionRows>
          <SectionRow layout="setting" name="Entries" testId="contest-expansion-entries" value={describeEntries(state, locale)} />
          {state.expandedTo !== null ? (
            <SectionRow layout="setting" name={displayString('page.billing.expansionExpandedTo')} testId="contest-expansion-expanded-to" value={displayString('page.billing.expansionEntryCount', { count: state.expandedTo, n: formatNumber(state.expandedTo, locale) })} />
          ) : null}
        </SectionRows>
        {isFull && state.expandable ? (
          <SectionBody>
            <Notice data-testid="contest-expansion-full" tone="warning">
              {displayString('page.billing.expansionFullAt', { count: state.entriesPerContest ?? 0, n: formatNumber(state.entriesPerContest ?? 0, locale) })}
            </Notice>
          </SectionBody>
        ) : null}
        {state.offers.length > 0 ? (
          <SectionRows>
            {state.offers.map((offer) => (
              <SectionRow
                layout="setting"
                aside={(
                  <Button
                    data-testid={`contest-expansion-expand-${offer.entriesPerContest}`}
                    disabled={!isLeagueActive || state.paymentsEnabled || expand.isPending}
                    onClick={() => void expand.run({ path: { id: leagueId, contestId }, body: { entriesPerContest: offer.entriesPerContest } }, { locale })}
                    size="sm"
                    variant="secondary"
                  >
                    {displayString('page.billing.contestExpansionExpand')}
                  </Button>
                )}
                key={offer.entriesPerContest}
                name={displayString('page.billing.contestExpansionUpTo', { entries: offer.entriesPerContest })}
                testId={`contest-expansion-offer-${offer.entriesPerContest}`}
                value={describeOfferPrice(offer, state.paymentsEnabled, locale)}
              />
            ))}
          </SectionRows>
        ) : null}
        {(state.paymentsEnabled && state.offers.length > 0) || expand.error !== null ? (
          <SectionBody>
            {state.paymentsEnabled && state.offers.length > 0 ? (
              <SectionNote testId="contest-expansion-checkout-unavailable">
                {displayString('page.billing.contestExpansionPayingForAn')}
              </SectionNote>
            ) : null}
            {expand.error !== null ? (
              <Notice data-testid="contest-expansion-expand-error" tone="danger">
                {extractErrorMessage(expand.error, {
                  fallback: displayString('page.billing.contestExpansionWeCouldNot2'),
                })}
              </Notice>
            ) : null}
          </SectionBody>
        ) : null}
        {canGrant ? <GrantExpansionForm contestId={contestId} leagueId={leagueId} /> : null}
      </SectionStack>
    </SectionCard>
  );
}

/** A root admin gives the contest any size above its cap, free, with a reason the history shows. */
function GrantExpansionForm({
  leagueId,
  contestId,
}: {
  leagueId: string;
  contestId: string;
}) {
  const [entries, setEntries] = useState('');
  const [reason, setReason] = useState('');
  const { locale } = useDisplayPreferences();
  const grant = useWrite(grantExpansionWrite);
  const giveExpansion = async () => {
    const outcome = await grant.run({
      path: { id: leagueId, contestId },
      body: { entriesPerContest: Number(entries), reason },
    }, { locale });
    if (!outcome.saved) return;
    setEntries('');
    setReason('');
  };
  const entriesValue = Number(entries);
  const isValid = Number.isInteger(entriesValue) && entriesValue >= 1 && formText().parse(reason).length > 0;

  return (
    <form
      className="space-y-3 px-4 py-4"
      data-testid="contest-expansion-grant"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (isValid) void giveExpansion();
      }}
    >
      <p className="text-sm font-medium">{displayString('page.billing.contestExpansionGiveAnExpansion')}</p>
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-36">
          <FormField label={displayString('page.billing.contestExpansionEntries')}>
            <Input
              data-testid="contest-expansion-grant-entries"
              min={1}
              onChange={(event) => setEntries(event.target.value)}
              step={1}
              type="number"
              value={entries}
            />
          </FormField>
        </div>
        <div className="min-w-48 flex-1">
          <FormField label={displayString('page.billing.contestExpansionReason')}>
            <Input
              data-testid="contest-expansion-grant-reason"
              maxLength={200}
              onChange={(event) => setReason(event.target.value)}
              value={reason}
            />
          </FormField>
        </div>
        <Button data-testid="contest-expansion-grant-submit" disabled={!isValid || grant.isPending} type="submit" variant="secondary">
          {grant.isPending ? displayString('page.billing.contestExpansionGiving') : displayString('page.billing.contestExpansionGiveFree')}
        </Button>
      </div>
      {grant.error !== null ? (
        <Notice data-testid="contest-expansion-grant-error" tone="danger">
          {extractErrorMessage(grant.error, {
            fallback: displayString('page.billing.contestExpansionWeCouldNot3'),
          })}
        </Notice>
      ) : null}
    </form>
  );
}
