import { ContestStatus, formatContestRules, formatEntriesPerTeam, formatContestTypeName, formatParticipantCount, type SportNoun, sportVocabulary, LeagueStatus } from '@poolmaster/contract';
import { eventNameLabel, slotLabel, displayString } from '@poolmaster/contract/display-strings';
import { Lock, Trophy } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import type { EffectiveTierDto } from '@/lib/api';
import { hasErrorCode } from '@/lib/errors';
import { ContestExpansionSection } from '@/features/billing/contest-expansion-section';
import {
  buildLeagueAdminContestEditPath,
  buildLeagueAdminContestsPath,
} from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import {
  Button,
  DeleteButton,
  DateDisplay,
  EmptyState,
  EnumBadge,
  ErrorState,
  HelpTip,
  LinkButton,
  LoadingState,
  PendingPage,
  PageHeader,
  refetchFailed,
  SectionCard,
  SectionEmpty,
  SectionRow,
  SectionRows,
  Text,
  Icon,
  InlinePair,
} from '@/features/shared/ui';
import { eventOfFirstSlot, eventOfSlot } from './contest-events';
import { squaresBoxLimitRulesOf } from './contest-rules/squares';
import { ContestStatusCard } from './contest-status-card';
import { ChangeContestEventDialog } from './change-contest-event-dialog';
import { SquaresBoxLimitDialog } from './squares-box-limit-dialog';
import { deleteContestWrite } from './contest-lifecycle-writes';
import { useContestEventQuery } from './use-contest-schedule';
import { useLiveContestQuery } from './use-contest-query';
import { managedContestReads, useManagedContestQuery } from './use-managed-contest-query';

function FixedNote() {
  return (
    <span className="inline-flex items-center text-xs text-muted-foreground">
      <InlinePair><Icon icon={Lock} size={13} />{displayString('page.contests.manageFixed')}</InlinePair>
      <HelpTip label={displayString('page.contests.manageWhyFixed')} testId="manage-contest-fixed-help">{displayString('page.contests.manageSetAtCreation')}</HelpTip>
    </span>
  );
}

/** The event's tiers, Tier 1 on top, one per row with its golfer count. */
function ContestTiersSection({
  eventName,
  noun,
  tiers,
  title,
}: {
  eventName: string;
  noun: SportNoun;
  tiers: EffectiveTierDto[];
  title: string;
}) {

  return (
    <SectionCard
      help={displayString('page.contests.manageTiersHelp', { event: eventName })}
      testId="contest-tiers"
      title={title}
    >
      {tiers.length ? (
        <SectionRows>
          {tiers.map((tier) => (
            <SectionRow
              layout="setting"
              key={tier.tierKey}
              name={displayString('page.contests.manageTierNumber', { n: tier.tierNumber })}
              testId={`contest-tier-${tier.tierNumber}`}
              value={formatParticipantCount(tier.assignments.length, noun)}
            />
          ))}
        </SectionRows>
      ) : (
        <SectionEmpty testId="contest-tiers-empty">{displayString('page.contests.manageNoTiers')}</SectionEmpty>
      )}
    </SectionCard>
  );
}

/**
 * Commissioner tools › Contests › one contest: its status and next step first, then its settings
 * as rows with one Edit while it is not open, how much it counts toward its cup until it is
 * final, its tiers, and Delete contest in the danger zone.
 */
export function ManageContestPage() {
  const navigate = useNavigate();
  const { leagueCode = '', contestId = '' } = useParams<{ leagueCode: string; contestId: string }>();
  // `CommissionerRouteGuard` has loaded the league and admitted the viewer before this renders.
  const { league, viewer } = useLeagueContext(leagueCode);
  const leagueId = league?.id ?? '';
  // Checked again when the API says to, so the status card's next step changes at the contest's lock on an open page.
  const { contestQuery, asOf } = useLiveContestQuery(contestId, () => managedContestReads(contestId));
  const managedContestQuery = useManagedContestQuery(league?.id, contestId);
  const contest = contestQuery.data ?? null;
  // The first event: its start is when entries close, and the status card counts down to it.
  const firstEventId = (contest ? eventOfFirstSlot(contest)?.sportEventId : undefined)
    ?? managedContestQuery.data?.sportEvents.at(0)?.sportEventId;
  const eventQuery = useContestEventQuery(firstEventId ?? '');
  const [isChangeEventOpen, setIsChangeEventOpen] = useState(false);
  const [isBoxLimitOpen, setIsBoxLimitOpen] = useState(false);
  const contestsPath = buildLeagueAdminContestsPath(leagueCode);

  if (!league) {
    return null;
  }
  if (contestQuery.isLoading || managedContestQuery.isLoading || eventQuery.isLoading) {
    return <PendingPage spacing={8} testId="manage-contest-pending"><LoadingState body={displayString('page.contests.manageLoading')} testId="manage-contest-loading" /></PendingPage>;
  }
  // A contest that is gone answers CONTEST_NOT_FOUND; one of another league is not this league's either.
  const isContestMissing = hasErrorCode(contestQuery.error, 'CONTEST_NOT_FOUND')
    || (contest !== null && contest.leagueId !== league.id);
  if ((contestQuery.isError && !isContestMissing) || managedContestQuery.isError || eventQuery.isError) {
    return (
      <PendingPage spacing={8} testId="manage-contest-pending">
        <ErrorState
          body={displayString('page.contests.manageLoadFailed')}
          onRetry={refetchFailed(contestQuery, managedContestQuery, eventQuery)}
          testId="manage-contest-error"
        />
      </PendingPage>
    );
  }
  const managedContest = managedContestQuery.data;
  const event = eventQuery.data;
  if (!contest || isContestMissing || !managedContest || !event) {
    return (
      <EmptyState
        action={<LinkButton to={contestsPath} variant="secondary">{displayString('page.contests.manageAllContests')}</LinkButton>}
        body={displayString('page.contests.manageMaybeDeleted')}
        testId="manage-contest-not-found"
        title={displayString('page.contests.manageNotInLeague')}
      />
    );
  }

  const isNotOpen = contest.status === ContestStatus.DRAFT;
  // A tiered contest and a Clutch Card pick by tier (#2054): the API says so, with the tiers each picks from.
  const isTiered = managedContest.picksByTier;
  const { configuration } = managedContest;
  // A squares contest's rules as its box limit row and dialog read them; null for any other contest.
  const boxLimitRules = squaresBoxLimitRulesOf(configuration);
  const rules = formatContestRules(
    configuration,
    { tierCount: managedContest.tierCount, rosterSize: managedContest.rosterSize },
    sportVocabulary(event.sport).participant,
    managedContest.salaryCap,
  );
  const eventLabel = event.venue ? `${eventNameLabel(event)} · ${event.venue}` : eventNameLabel(event);
  const isMultiEvent = contest.sportEvents.length > 1;
  // Whether Change event is offered is the API's rule (#2634): in Set up, and not a squares contest.
  const canChangeEvent = managedContest.canChangeCoverage;
  const eventNamesById = new Map(contest.sportEvents.map((sportEvent) => [sportEvent.sportEventId, eventNameLabel(sportEvent)]));

  return (
    <section className="space-y-8" data-testid="manage-contest-page">
      <PageHeader
        icon={<Trophy aria-hidden size={22} />}
        meta={(
          <span data-testid="manage-contest-event">
            {eventNameLabel(event)} · {displayString('page.contests.manageStarts')} <DateDisplay tone="inherit" value={event.startDate} />
          </span>
        )}
        // The stage the lifecycle panel's track shows as current.
        status={<EnumBadge enum="ContestStatus" testId="manage-contest-stage" value={contest.status} />}
        title={contest.name}
        testId="manage-contest-identity"
      />

      <ContestStatusCard
        asOf={asOf}
        configuration={configuration}
        contest={contest}
        openBlockedBy={managedContest.openBlockedBy}
        previewRefusal={managedContest.previewRefusal}
        nobodyHasEntered={managedContest.nobodyHasEntered}
        squadsYetToEnter={managedContest.squadsYetToEnter}
        event={event}
        leagueCode={leagueCode}
        tiebreaker={managedContest.tiebreaker}
      />

      <SectionCard
        // Whether the rules can still be edited is the API's rule (#2873): in Set up only.
        trailing={managedContest.canEditRules ? (
          <LinkButton
            data-action="edit-rules"
            data-testid="manage-contest-edit"
            isDisabled={league.status !== LeagueStatus.ACTIVE}
            size="sm"
            to={buildLeagueAdminContestEditPath(leagueCode, contest.id)}
            variant="secondary"
          >
            {displayString('page.contests.manageEdit')}
          </LinkButton>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="manage-contest-locked">
            <Lock aria-hidden size={13} />
            {displayString('page.contests.manageLocked')}
          </span>
        )}
        help={isNotOpen
          ? displayString('page.contests.manageSettingsHelpOpen')
          : displayString('page.contests.manageSettingsHelpLocked')}
        testId="manage-contest-settings"
        title={displayString('page.contests.manageContest')}
      >
        <SectionRows>
          <SectionRow layout="setting" name={displayString('page.contests.manageName')} testId="manage-contest-name" value={<span className="font-semibold">{contest.name}</span>} />
          <SectionRow
            layout="setting"
            // In Set up a contest can move to another start of its contest type in its Season
            // (#2014, #2634), as the API says; a squares contest's event came with its game, so it stays.
            aside={isNotOpen ? (!canChangeEvent ? <FixedNote /> : (
              <Button
                data-action="change-event"
                data-testid="manage-contest-change-event"
                disabled={league.status !== LeagueStatus.ACTIVE}
                onClick={() => setIsChangeEventOpen(true)}
                size="sm"
                variant="secondary"
              >
                {displayString('page.contests.manageChange')}
              </Button>
            )) : undefined}
            name={isMultiEvent ? displayString('page.contests.manageEvents') : displayString('page.contests.manageEvent')}
            testId="manage-contest-event-row"
            value={(
              <>
                {isMultiEvent ? displayString('page.contests.manageEventCount', { n: contest.sportEvents.length }) : eventLabel}
                <Text as="div" variant="caption">
                  {isMultiEvent ? displayString('page.contests.manageFirstEventStarts') : displayString('page.contests.manageStarts')}{' '}
                  <DateDisplay tone="inherit" value={event.startDate} />.
                  {/* Where members do not pick, as the API says, the draw closes entries. */}
                  {contest.membersPick
                    ? ` ${displayString('page.contests.manageEntriesCloseThen')}`
                    : ` ${displayString('page.contests.manageEntriesCloseAtDraw')}`}
                </Text>
              </>
            )}
          />
          <SectionRow
            layout="setting"
            aside={isNotOpen ? <FixedNote /> : undefined}
            name={displayString('page.contests.manageFormat')}
            testId="manage-contest-format"
            value={formatContestTypeName(contest.contestType)}
          />
          <SectionRow layout="setting" name={displayString('page.contests.manageRules')} testId="manage-contest-rules" value={rules} />
          {boxLimitRules !== null ? (
            <SectionRow
              layout="setting"
              // An open squares contest's box limit changes until the draw (#711), as the API says.
              aside={managedContest.canChangeBoxLimit ? (
                <Button
                  data-action="change-box-limit"
                  data-testid="manage-contest-change-box-limit"
                  disabled={league.status !== LeagueStatus.ACTIVE}
                  onClick={() => setIsBoxLimitOpen(true)}
                  size="sm"
                  variant="secondary"
                >
                  {displayString('page.contests.manageChange')}
                </Button>
              ) : undefined}
              name={displayString('page.contests.manageBoxesPerTeam')}
              testId="manage-contest-box-limit"
              value={boxLimitRules.maxSquaresPerEntry}
            />
          ) : null}
          <SectionRow
            layout="setting"
            name={displayString('page.contests.manageEntriesPerMember')}
            testId="manage-contest-entries-per-team"
            value={formatEntriesPerTeam(configuration.maxEntriesPerSquad)}
          />
        </SectionRows>
      </SectionCard>

      {contest.coveredSlots.length > 1 ? (
        <SectionCard help={displayString('page.contests.manageSetAtCreation')} testId="manage-contest-slot-list" title={displayString('page.contests.manageCoversInOrder')}>
          <SectionRows>
            {contest.coveredSlots.map((slot, index) => {
              const slotEvent = eventOfSlot(contest, slot);
              return (
                <SectionRow
                  facts={slotEvent ? <DateDisplay tone="inherit" value={slot.startsAt ?? slotEvent.startDate} /> : undefined}
                  key={slot.seasonSlotId}
                  name={slotLabel(slot)}
                  testId={`manage-contest-slot-${slot.seasonSlotId}`}
                  value={index + 1}
                />
              );
            })}
          </SectionRows>
        </SectionCard>
      ) : null}

      <ContestExpansionSection
        canGrant={viewer.isRootAdmin}
        contestId={contest.id}
        isLeagueActive={league.status === LeagueStatus.ACTIVE}
        leagueId={league.id}
      />

      {isTiered ? managedContest.sportEvents.map((managedEvent) => (
        <ContestTiersSection
          eventName={eventNamesById.get(managedEvent.sportEventId) ?? eventNameLabel(event)}
          key={managedEvent.sportEventId}
          noun={sportVocabulary(event.sport).participant}
          tiers={managedEvent.effectiveTiers}
          title={isMultiEvent ? displayString('page.contests.manageEventTiers', { event: eventNamesById.get(managedEvent.sportEventId) ?? eventNameLabel(event) }) : displayString('page.contests.manageTiers')}
        />
      )) : null}

      {isNotOpen ? (
        <SectionCard testId="manage-contest-danger-zone" tone="danger">
          <SectionRows>
            <SectionRow
              layout="action"
              aside={(
                <DeleteButton
                  action={{
                    write: deleteContestWrite,
                    request: { path: { contestId } },
                    shown: { contestName: contest.name },
                    then: () => void navigate(contestsPath),
                  }}
                  data-testid="contest-delete"
                  label={displayString('page.contests.manageDeleteContest')}
                  unavailable={league.status === LeagueStatus.ACTIVE ? undefined : displayString('page.contests.manageDeleteInactiveLeague')}
                />
              )}
              facts={displayString('page.contests.manageDeleteFacts')}
              name={displayString('page.contests.manageDeleteContest')}
            />
          </SectionRows>
        </SectionCard>
      ) : null}

      {isNotOpen && canChangeEvent ? (
        <ChangeContestEventDialog
          contestId={contestId}
          currentEvent={event}
          leagueCode={leagueCode}
          leagueId={leagueId}
          onOpenChange={setIsChangeEventOpen}
          open={isChangeEventOpen}
        />
      ) : null}

      {boxLimitRules !== null && managedContest.canChangeBoxLimit ? (
        <SquaresBoxLimitDialog
          contestId={contestId}
          fixedEntryLimit={managedContest.fixedEntryLimit}
          key={boxLimitRules.maxSquaresPerEntry}
          leagueCode={leagueCode}
          leagueId={leagueId}
          maxBoxes={managedContest.rulesLimits.maxSquaresPerEntryMax}
          onOpenChange={setIsBoxLimitOpen}
          open={isBoxLimitOpen}
          rules={boxLimitRules}
        />
      ) : null}
    </section>
  );
}
