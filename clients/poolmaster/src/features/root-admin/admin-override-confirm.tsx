import { useState, type ReactNode } from 'react';
import { enumLabel, sportWord } from '@poolmaster/contract/display-strings';
import { AdminOverrideFact, AdminOverrideRemoval, AdminOverrideStatus, assertNever, PeriodKind, ProviderSyncFindingAction, type Sport } from '@poolmaster/contract';
import { ConfirmDialog, DateDisplay, FormField, Notice, QueryState, StatusBadge, Text, Textarea, showToast } from '@/features/shared/ui';
import type { AdminOverrideConsequenceDto, AdminOverrideResponse, AdminOverrideValueDto } from '@/lib/api';
import { automaticResettleText, ADMIN_OVERRIDE_WORDS } from './admin-override-text';
import { ResettleQueuedAt } from './resettle-queued-at';
import { errorCodeMessage, extractErrorMessage } from '@/lib/errors';
import { formText } from '@/features/shared/ui/form-text';
import { useAdminOverrideAction, useAdminOverrideQuery, type AdminOverrideAction } from './use-admin-overrides';

type AdminOverride = AdminOverrideResponse['adminOverride'];

/** The actions that open a new decision of the admin's, so they ask why. */
const NOTE_LABELS: Partial<Record<AdminOverrideAction, string>> = {
  [ProviderSyncFindingAction.KEEP_OVERRIDE]: 'Why you are keeping it',
  [ProviderSyncFindingAction.PUT_VALUE_BACK]: 'Why you are putting it back',
};

/**
 * A value of an overridden fact, in its fact's own shape: a kickoff as a time, a side's periods as
 * their points in order, a side's final as its score with its shoot-out kicks, named by the sport's
 * own word for a shoot-out where it has one, a field row's number or status as itself, a golfer's
 * round as its strokes, to par and how far it went, a Game's status as itself, a runner's race result as its place and how it ended.
 */
function AdminOverrideValue({ value, sport }: { value: AdminOverrideValueDto; sport: Sport }) {
  switch (value.fact) {
    case AdminOverrideFact.GAME_KICKOFF:
      return <DateDisplay value={value.kickoff} />;
    case AdminOverrideFact.GAME_PERIOD_SCORES:
      return <span>{value.periods.map((period) => String(period.score)).join(' · ')}</span>;
    case AdminOverrideFact.GAME_SIDE_SCORE:
      return <span>{value.shootoutScore === null ? String(value.score) : `${String(value.score)} (${sportWord(sport, 'shootout') ?? enumLabel('PeriodKind', PeriodKind.SHOOTOUT)} ${String(value.shootoutScore)})`}</span>;
    case AdminOverrideFact.FIELD_ROW_RANKING:
      return <span>{String(value.ranking)}</span>;
    case AdminOverrideFact.FIELD_ROW_SEED:
      return <span>{String(value.seedNumber)}</span>;
    case AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN:
      return <span>{String(value.oddsToWin)}</span>;
    case AdminOverrideFact.FIELD_ROW_STATUS:
      return <span>{enumLabel('SportEventParticipantStatus', value.status)}</span>;
    case AdminOverrideFact.STROKE_PLAY_ROUND:
      return <span>{strokePlayRoundText(value)}</span>;
    case AdminOverrideFact.RACE_RESULT:
      return <span>{raceResultText(value)}</span>;
    case AdminOverrideFact.GAME_PLAYER_STAT:
      return <span>{String(value.value)}</span>;
    case AdminOverrideFact.FIELD_ROW_PLACE:
      return <span>{value.displayPosition}</span>;
    case AdminOverrideFact.SEASON_SCHEDULE_STATE:
      return <span>{enumLabel('SeasonScheduleState', value.scheduleState)}</span>;
    case AdminOverrideFact.SEASON_SLOT_START:
      return <DateDisplay value={value.startsAt} />;
    case AdminOverrideFact.WEEK_POLL:
      return <span>{`${String(value.ranks.length)} teams ranked`}</span>;
    case AdminOverrideFact.PARTICIPANT_NAME:
      return <span>{value.name}</span>;
    case AdminOverrideFact.PARTICIPANT_NATIONALITY:
      return <span>{value.nationality}</span>;
    case AdminOverrideFact.PARTICIPANT_STATUS:
      return <span>{enumLabel('ParticipantStatus', value.status)}</span>;
    case AdminOverrideFact.SLOT_VALUATION_TIER:
      return <span>{value.tierKey}</span>;
    case AdminOverrideFact.SLOT_VALUATION_PRICE:
      return <span>{String(value.price)}</span>;
    case AdminOverrideFact.EVENT_NAME:
      return <span>{value.name}</span>;
    case AdminOverrideFact.EVENT_VENUE:
      return <span>{value.venue}</span>;
    case AdminOverrideFact.EVENT_LOCATION:
      return <span>{value.location}</span>;
    case AdminOverrideFact.GAME_STATUS:
      return <span>{enumLabel('MatchStatus', value.status)}</span>;
    default:
      return assertNever(value);
  }
}

/** A golfer's round as the admin entered it: strokes, to par, then how it ended, or the holes played while it is being played. */
function strokePlayRoundText(round: Extract<AdminOverrideValueDto, { fact: typeof AdminOverrideFact.STROKE_PLAY_ROUND }>): string {
  const where = round.status !== null ? enumLabel('GameSideStatus', round.status) : round.thru === null ? null : `thru ${String(round.thru)}`;
  return [`${String(round.strokes)} strokes`, `${String(round.scoreToPar)} to par`, where].filter((part) => part !== null).join(' · ');
}

/** A runner's race result as the admin entered it: its place where it has one, then how its race ended. */
function raceResultText(result: Extract<AdminOverrideValueDto, { fact: typeof AdminOverrideFact.RACE_RESULT }>): string {
  return [result.position === null ? null : `Place ${String(result.position)}`, enumLabel('GameSideStatus', result.status)].filter((part) => part !== null).join(' · ');
}

/** The override's badge: Admin with its kind, and Kept over feed once an admin has ruled. */
export function AdminOverrideBadges({ override, testId }: { override: Pick<AdminOverride, 'kind' | 'status'>; testId: string }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <StatusBadge data-testid={`${testId}-kind`} tone="info">{`Admin · ${enumLabel('AdminOverrideKind', override.kind)}`}</StatusBadge>
      {override.status === AdminOverrideStatus.KEPT_OVER_FEED
        ? <StatusBadge data-testid={`${testId}-kept`} tone="warning">{enumLabel('AdminOverrideStatus', override.status)}</StatusBadge>
        : null}
    </span>
  );
}

/** The consequence the API sends for an action, in words: what a confirm shows before the action is taken. */
function consequenceText(consequence: AdminOverrideConsequenceDto, sport: Sport): ReactNode {
  switch (consequence.action) {
    case ProviderSyncFindingAction.REMOVE_OVERRIDE:
      switch (consequence.removal) {
        case AdminOverrideRemoval.CLEARS_VALUE:
          return (
            <>
              Your value is cleared, and the feed&apos;s next sync writes whatever it sends.
              {consequence.contestCount === null || consequence.contestCount === 0 ? null : <> {consequence.contestCount === 1 ? '1 contest is' : `${String(consequence.contestCount)} contests are`} played on it and lose their games until then.</>}
              {automaticResettleText(consequence.automaticResettle)}
            </>
          );
        case AdminOverrideRemoval.SYNCS_FEED:
          return (
            <>
              Your correction is closed and the feed is asked for this event now. Your value stays until that sync writes the feed&apos;s
              {consequence.feedValue === null ? '.' : <>, which last sent <Text as="span" weight="medium"><AdminOverrideValue sport={sport} value={consequence.feedValue} /></Text>.</>}
              {automaticResettleText(consequence.automaticResettle)}
            </>
          );
        case AdminOverrideRemoval.WRITES_HELD_FEED_VALUE:
          return (
            <>
              Your correction is closed, and the value the feed last sent
              {' ('}<Text as="span" weight="medium"><AdminOverrideValue sport={sport} value={consequence.feedValue} /></Text>, sent <DateDisplay value={consequence.feedValueAt} />) is written now.
              {automaticResettleText(consequence.automaticResettle)}
            </>
          );
        case AdminOverrideRemoval.FEEDS_NEXT_WRITE:
          return <>Your correction is closed. Your value stays until the feed next writes it, which can&apos;t be asked for now.{automaticResettleText(consequence.automaticResettle)}</>;
        case AdminOverrideRemoval.WRITES_UNSTATED_VALUE:
          return (
            <>
              Your correction is closed and <Text as="span" weight="medium"><AdminOverrideValue sport={sport} value={consequence.valueBecomes} /></Text>, the value it started with, is written now.
              {consequence.syncQueued ? ' The feed is asked for this event too, and writes its own value if it sends one.' : ''}
              {automaticResettleText(consequence.automaticResettle)}
            </>
          );
        case AdminOverrideRemoval.RECALCULATES:
          return <>Your value is closed, and this row&apos;s tier or price is calculated again now by the event&apos;s automatic tiering or pricing.{automaticResettleText(consequence.automaticResettle)}</>;
        default:
          return assertNever(consequence);
      }
    case ProviderSyncFindingAction.KEEP_OVERRIDE:
      return <>Your value stays over the feed&apos;s <Text as="span" weight="medium"><AdminOverrideValue sport={sport} value={consequence.keptAgainst} /></Text>. You hear about it again only if the feed sends something different.</>;
    case ProviderSyncFindingAction.PUT_VALUE_BACK:
      return (
        <>
          Your value <Text as="span" weight="medium"><AdminOverrideValue sport={sport} value={consequence.valueBecomes} /></Text> is written back
          {consequence.replaces === null ? '' : <> over the feed&apos;s <Text as="span" weight="medium"><AdminOverrideValue sport={sport} value={consequence.replaces} /></Text></>}
          {' as a correction, and the feed\'s value is held out from then on.'}
          {automaticResettleText(consequence.automaticResettle)}
        </>
      );
    case ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL:
      return 'The feed\'s value stays in use and this finding is closed.';
    default:
      return assertNever(consequence);
  }
}

/**
 * The confirm of one action on a root admin override (#3281; rules/ux-rules.md §12 items 17 and
 * 18): it reads the override when it opens and shows the consequence the API gives for the action,
 * so Yes is offered only once that answer is in, and only while the override still offers the
 * action. Keep and Put back ask for a note.
 */
/** The override's confirm for one action; `sport` is its league's, which its values are worded by. */
export function AdminOverrideConfirm({ overrideId, action, open, onClose, sport, testId }: { overrideId: string; action: AdminOverrideAction; open: boolean; onClose: () => void; sport: Sport; testId: string }) {
  const [note, setNote] = useState('');
  const label = enumLabel('ProviderSyncFindingAction', action);
  const override = useAdminOverrideQuery(overrideId, open);
  const mutation = useAdminOverrideAction(overrideId, action, {
    onSuccess: (answer) => {
      setNote('');
      onClose();
      showToast({
        title: `${label}: done`,
        tone: 'success',
        description: answer.resettleQueued === null ? undefined : <ResettleQueuedAt at={answer.resettleQueued.dueAt} testId={`${testId}-resettle-queued`} />,
      });
    },
  });
  const consequence = override.data?.actions.find((each) => each.action === action);
  const noteLabel = NOTE_LABELS[action];
  return (
    <ConfirmDialog
      confirmLabel={label}
      confirmTestId={`${testId}-confirm`}
      error={mutation.isError ? extractErrorMessage(mutation.error, { fallback: 'We could not do that.' }) : null}
      isConfirmDisabled={consequence === undefined || (noteLabel !== undefined && formText().parse(note) === '')}
      isPending={mutation.isPending}
      onCancel={onClose}
      onConfirm={() => mutation.mutate(formText().parse(note))}
      onOpenChange={(next) => (next ? undefined : onClose())}
      open={open}
      pendingLabel="Saving..."
      testId={testId}
      title={`${label}?`}
    >
      <QueryState
        error={extractErrorMessage(override.error, { fallback: 'We could not load this entry.' })}
        loading="Loading..."
        query={override}
        testId={`${testId}-override`}
      >
        {(loaded) => (
          <div className="space-y-3">
            <div className="space-y-1">
              <AdminOverrideBadges override={loaded} testId={testId} />
              <Text data-testid={`${testId}-who`} tone="muted">
                {loaded.enteredBy === null ? '' : `${loaded.enteredBy.displayName} · `}<DateDisplay value={loaded.enteredAt} />{` · “${loaded.note}”`}
              </Text>
            </div>
            {consequence === undefined
              ? <Notice data-testid={`${testId}-not-offered`} tone="warning">{loaded.yearClosed ? errorCodeMessage('ADMIN_OVERRIDE_YEAR_CLOSED') : ADMIN_OVERRIDE_WORDS.notOffered}</Notice>
              : <Notice data-testid={`${testId}-consequence`} tone="warning">{consequenceText(consequence, sport)}</Notice>}
            {noteLabel === undefined || consequence === undefined ? null : (
              <FormField label={noteLabel}>
                <Textarea data-testid={`${testId}-note`} onChange={(event) => setNote(event.target.value)} rows={3} value={note} />
              </FormField>
            )}
          </div>
        )}
      </QueryState>
    </ConfirmDialog>
  );
}
