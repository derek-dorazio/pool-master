import { formText } from '@/features/shared/ui/form-text';
import { displayString } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import {
  expandContest,
  grantContestExpansion,
  type ContestExpansionOffer,
  type ContestExpansionResponse,
} from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { Button, ErrorState, formatMoneyCents, formatNumber, FormField, Input, LoadingState, Notice, SectionBody, SectionCard, SectionNote, SectionRow, SectionRows, SectionStack, useDisplayPreferences } from '@/features/shared/ui';
import { contestExpansionReads, useContestExpansionQuery } from './use-contest-expansion-query';
import { paymentReads } from './use-payments-queries';
import { leagueContestReads } from '@/features/contests/use-league-contests-query';
import { contestReads } from '@/features/contests/use-contest-query';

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
  const invalidates = [
    ...contestExpansionReads(leagueId, contestId),
    ...contestReads(contestId),
    ...leagueContestReads(leagueId),
    ...paymentReads(leagueId),
  ];

  const expandMutation = useInvalidatingMutation({
    mutationFn: async (entriesPerContest: number) => {
      const response = await expandContest({ path: { id: leagueId, contestId }, body: { entriesPerContest } });
      return response.data;
    },
    invalidates,
  });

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
                    disabled={!isLeagueActive || state.paymentsEnabled || expandMutation.isPending}
                    onClick={() => expandMutation.mutate(offer.entriesPerContest)}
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
        {(state.paymentsEnabled && state.offers.length > 0) || expandMutation.isError ? (
          <SectionBody>
            {state.paymentsEnabled && state.offers.length > 0 ? (
              <SectionNote testId="contest-expansion-checkout-unavailable">
                {displayString('page.billing.contestExpansionPayingForAn')}
              </SectionNote>
            ) : null}
            {expandMutation.isError ? (
              <Notice data-testid="contest-expansion-expand-error" tone="danger">
                {extractErrorMessage(expandMutation.error, {
                  fallback: displayString('page.billing.contestExpansionWeCouldNot2'),
                })}
              </Notice>
            ) : null}
          </SectionBody>
        ) : null}
        {canGrant ? <GrantExpansionForm contestId={contestId} invalidates={invalidates} leagueId={leagueId} /> : null}
      </SectionStack>
    </SectionCard>
  );
}

/** A root admin gives the contest any size above its cap, free, with a reason the history shows. */
function GrantExpansionForm({
  leagueId,
  contestId,
  invalidates,
}: {
  leagueId: string;
  contestId: string;
  invalidates: ReadonlyArray<readonly unknown[]>;
}) {
  const [entries, setEntries] = useState('');
  const [reason, setReason] = useState('');
  const grantMutation = useInvalidatingMutation({
    mutationFn: async () => {
      const response = await grantContestExpansion({
        path: { id: leagueId, contestId },
        body: { entriesPerContest: Number(entries), reason },
      });
      return response.data;
    },
    onSuccess: () => {
      setEntries('');
      setReason('');
    },
    invalidates: [...invalidates],
  });
  const entriesValue = Number(entries);
  const isValid = Number.isInteger(entriesValue) && entriesValue >= 1 && formText().parse(reason).length > 0;

  return (
    <form
      className="space-y-3 px-4 py-4"
      data-testid="contest-expansion-grant"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (isValid) grantMutation.mutate();
      }}
    >
      <p className="text-sm font-medium">{displayString('page.billing.contestExpansionGiveAnExpansion')}</p>
      <div className="flex flex-wrap items-end gap-3">
        <FormField className="w-36" label={displayString('page.billing.contestExpansionEntries')}>
          <Input
            data-testid="contest-expansion-grant-entries"
            min={1}
            onChange={(event) => setEntries(event.target.value)}
            step={1}
            type="number"
            value={entries}
          />
        </FormField>
        <FormField className="min-w-48 flex-1" label={displayString('page.billing.contestExpansionReason')}>
          <Input
            data-testid="contest-expansion-grant-reason"
            maxLength={200}
            onChange={(event) => setReason(event.target.value)}
            value={reason}
          />
        </FormField>
        <Button data-testid="contest-expansion-grant-submit" disabled={!isValid || grantMutation.isPending} type="submit" variant="secondary">
          {grantMutation.isPending ? displayString('page.billing.contestExpansionGiving') : displayString('page.billing.contestExpansionGiveFree')}
        </Button>
      </div>
      {grantMutation.isError ? (
        <Notice data-testid="contest-expansion-grant-error" tone="danger">
          {extractErrorMessage(grantMutation.error, {
            fallback: displayString('page.billing.contestExpansionWeCouldNot3'),
          })}
        </Notice>
      ) : null}
    </form>
  );
}
