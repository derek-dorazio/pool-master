import { displayString } from '@poolmaster/contract/display-strings';
import { ContestStatus, ContestType, sportVocabulary } from '@poolmaster/contract';
import type { ContestDto, ContestManagementDetailDto, SportEventDto } from '@/lib/api';
import {
  buildLeagueContestPath,
} from '@/features/leagues/league-routing';
import {
  CheckList,
  LinkButton,
  Notice,
  Text,
  formatAndList,
  formatDateTimeDisplay,
  formatNumber,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { LifecyclePanel } from './lifecycle-panel';
import { OpenContestAction } from './open-contest-action';
import { PickPreviewAction } from './pick-preview-dialog';
import { formatTimeUntil, getContestReadinessChecks } from './contest-readiness';
import { RunDrawAction } from './run-draw-action';
import { useContestDrawState } from './use-contest-draw';

function NotOpenCard({
  configuration,
  contest,
  event,
  openBlockedBy,
  tiebreaker,
  tierCount,
}: {
  configuration: ContestManagementDetailDto['configuration'];
  contest: ContestDto;
  event: SportEventDto;
  openBlockedBy: ContestManagementDetailDto['openBlockedBy'];
  tiebreaker: ContestManagementDetailDto['tiebreaker'];
  tierCount: number;
}) {
  const checks = getContestReadinessChecks(event, { openBlockedBy, startsAt: contest.startsAt }, new Date());
  const isReady = checks.every((check) => check.isMet);

  return (
    <LifecyclePanel
      actions={(
        <>
          <OpenContestAction contestId={contest.id} contestName={contest.name} leagueId={contest.leagueId} />
          {/* A dialog, never the member page: members cannot see a contest until it is open. */}
          <PickPreviewAction
            configuration={configuration}
            contestName={contest.name}
            event={event}
            leagueId={contest.leagueId}
            participant={sportVocabulary(event.sport).participant}
            rulesError={null}
            contestType={configuration.contestType}
            scoring={configuration.scoring}
            surface="inverse"
            tiebreaker={tiebreaker}
            tierCount={tierCount}
          />
        </>
      )}
      help={displayString('page.contests.statusNotOpenHelp', { eventStart: sportVocabulary(event.sport).eventStart })}
      status={contest.status}
      title={isReady ? displayString('page.contests.statusReady') : displayString('page.contests.statusNotReady')}
    >
      <CheckList
        items={checks.map((check) => ({
          id: check.id,
          isMet: check.isMet,
          label: check.label,
          testId: `contest-readiness-${check.id}`,
        }))}
        surface="inverse"
        testId="contest-readiness-checks"
      />
    </LifecyclePanel>
  );
}

/**
 * The entries that submitted an event and the squads they belong to, as the single-contest read
 * counts them (#1197).
 */
function enteredTeams(contest: ContestDto) {
  return contest.entryCount === undefined || contest.enteredSquadCount === undefined
    ? null
    : { submittedEntryCount: contest.entryCount, teamCount: contest.enteredSquadCount };
}

function OpenCard({
  contest,
  event,
  leagueCode,
  squadsYetToEnter,
  teamCount,
}: {
  contest: ContestDto;
  event: SportEventDto;
  leagueCode: string;
  squadsYetToEnter: ContestManagementDetailDto['squadsYetToEnter'];
  teamCount: number;
}) {
  const displayPreferences = useDisplayPreferences();
  const { locale } = displayPreferences;
  const entered = enteredTeams(contest);

  return (
    <LifecyclePanel
      actions={<ViewInLeagueLink contestId={contest.id} leagueCode={leagueCode} />}
      help={contest.startsAt
        ? displayString('page.contests.statusOpenHelpAt', { eventStart: sportVocabulary(event.sport).eventStart, startsAt: formatDateTimeDisplay(contest.startsAt, displayPreferences) })
        : displayString('page.contests.statusOpenHelp', { eventStart: sportVocabulary(event.sport).eventStart })}
      stats={entered
        ? [
          { label: displayString('page.contests.statusEntries'), testId: 'contest-stat-entries', value: formatNumber(entered.submittedEntryCount, locale) },
          { label: displayString('page.contests.statusYetToEnter'), testId: 'contest-stat-teams-to-go', value: formatNumber(squadsYetToEnter.length, locale) },
          { label: displayString('page.contests.statusUntilClose'), testId: 'contest-stat-until-close', value: contest.startsAt ? formatTimeUntil(contest.startsAt) : displayString('word.notScheduled') },
        ]
        : undefined}
      status={contest.status}
      title={entered ? displayString('page.contests.statusMembersEntered', { entered: formatNumber(entered.teamCount, locale), total: formatNumber(teamCount, locale) }) : displayString('page.contests.statusMembersCanEnter')}
    >
      {/* Who to chase (#3437): the API's names, a team that started an entry marked so. */}
      {squadsYetToEnter.length ? (
        <Text data-testid="contest-yet-to-enter" tone="onInverseMuted">
          {displayString('page.contests.statusYetToEnterNames', {
            names: formatAndList(squadsYetToEnter.map((squad) => (squad.hasUnsubmittedEntry
              ? displayString('page.contests.statusYetToEnterStarted', { name: squad.name })
              : squad.name)), locale),
          })}
        </Text>
      ) : null}
    </LifecyclePanel>
  );
}

function ViewInLeagueLink({ contestId, leagueCode }: { contestId: string; leagueCode: string }) {
  return (
    <LinkButton data-testid="contest-view-in-league" to={buildLeagueContestPath(leagueCode, contestId)} variant="inverse">
      {displayString('page.contests.statusViewInLeague')}
    </LinkButton>
  );
}

/**
 * An open random-draw contest: entries waiting for the commissioner's draw, with Run draw, or
 * once it has run, when it ran and that entries are closed.
 */
function DrawOpenCard({
  contest,
  event,
  leagueCode,
}: {
  contest: ContestDto;
  event: SportEventDto;
  leagueCode: string;
}) {
  const displayPreferences = useDisplayPreferences();
  // Every entry, submitted or not: before a draw no entry is submitted, and the draw deals to all.
  const entryCount = contest.allEntryCount;
  const drawState = useContestDrawState(contest.id);
  const drawnAt = contest.drawnAt;

  const { eventStart, participant } = sportVocabulary(event.sport);
  // The contest's start is the API's, from its first covered game (#2015); none until that game is scheduled.
  const startsAt = contest.startsAt ? formatDateTimeDisplay(contest.startsAt, displayPreferences) : displayString('word.notScheduledYet');
  const untilStart = { label: displayString('page.contests.statusUntilStarts'), testId: 'contest-stat-until-close', value: contest.startsAt ? formatTimeUntil(contest.startsAt) : displayString('word.notScheduled') };

  if (drawnAt) {
    return (
      <LifecyclePanel
        actions={<ViewInLeagueLink contestId={contest.id} leagueCode={leagueCode} />}
        help={displayString('page.contests.statusDrawnHelp', { participants: participant.many, eventStart, startsAt })}
        stats={[
          { label: displayString('page.contests.statusDrawn'), testId: 'contest-draw-ran', value: formatDateTimeDisplay(drawnAt, displayPreferences) },
          untilStart,
        ]}
        status={contest.status}
        title={displayString('page.contests.statusDrawHasRun')}
      />
    );
  }

  return (
    <LifecyclePanel
      actions={(
        <>
          {/* Whether the draw can run now is the API's (`drawOpen`, #2854): the page works out no rule of its own. */}
          {drawState.data?.drawOpen && entryCount !== undefined ? (
            <RunDrawAction
              contestId={contest.id}
              entryCount={entryCount}
              leagueId={contest.leagueId}
              noun={participant}
              picksPerEntry={drawState.data.rosterSize}
            />
          ) : null}
          <ViewInLeagueLink contestId={contest.id} leagueCode={leagueCode} />
        </>
      )}
      help={displayString('page.contests.statusDrawHelp', { eventStart, startsAt, participants: participant.many })}
      stats={entryCount === undefined
        ? undefined
        : [{ label: displayString('page.contests.statusEntries'), testId: 'contest-stat-entries', value: formatNumber(entryCount, displayPreferences.locale) }, untilStart]}
      status={contest.status}
      title={entryCount === undefined ? displayString('page.contests.statusMembersCanEnter') : displayString('page.contests.statusWaitingForDraw', { count: entryCount })}
    >
      {drawState.isError ? (
        <Notice data-testid="contest-draw-state-error" tone="danger">
          {displayString('page.contests.statusDrawStateFailed')}
        </Notice>
      ) : null}
    </LifecyclePanel>
  );
}

function PlayedCard({
  contest,
  isFinal,
  leagueCode,
}: {
  contest: ContestDto;
  isFinal: boolean;
  leagueCode: string;
}) {
  const { locale } = useDisplayPreferences();
  const entered = enteredTeams(contest);

  return (
    <LifecyclePanel
      actions={(
        <LinkButton data-testid="contest-status-leaderboard" to={buildLeagueContestPath(leagueCode, contest.id)} variant="inverse">
          {isFinal ? displayString('page.contests.statusSeeResults') : displayString('page.contests.statusFullLeaderboard')}
        </LinkButton>
      )}
      stats={entered
        ? [
          { label: displayString('page.contests.statusEntries'), testId: 'contest-stat-entries', value: formatNumber(entered.submittedEntryCount, locale) },
          { label: displayString('page.contests.statusEntered'), testId: 'contest-stat-teams', value: formatNumber(entered.teamCount, locale) },
        ]
        : undefined}
      status={contest.status}
      title={isFinal ? displayString('page.contests.statusFinal') : displayString('page.contests.statusUnderWay')}
    />
  );
}

/**
 * What a contest needs from its commissioner now, by status: before opening, the readiness checks,
 * Open to league and Preview contest entry; while open, how many squads have entered (or, for a random draw, Run draw
 * and then when it ran); once live or final, the way to
 * its leaderboard.
 */
export function ContestStatusCard({
  configuration,
  contest,
  event,
  leagueCode,
  openBlockedBy,
  squadsYetToEnter,
  teamCount,
  tiebreaker,
  tierCount,
}: {
  /** The contest's saved rules: a set-up contest previews its entry from them. */
  configuration: ContestManagementDetailDto['configuration'];
  contest: ContestDto;
  event: SportEventDto;
  leagueCode: string;
  /** What holds a set-up contest's Open back now, the API's (#2015); null when it can open. */
  openBlockedBy: ContestManagementDetailDto['openBlockedBy'];
  /** The teams an open contest is still waiting on, the API's (#3437). */
  squadsYetToEnter: ContestManagementDetailDto['squadsYetToEnter'];
  teamCount: number;
  /** The contest's tiebreaker, the API's: a set-up contest's preview takes guesses in its range. */
  tiebreaker: ContestManagementDetailDto['tiebreaker'];
  /** The event's tier count, which a tiered preview needs. */
  tierCount: number;
}) {
  switch (contest.status) {
    case ContestStatus.DRAFT:
      return (
        <NotOpenCard
          configuration={configuration}
          contest={contest}
          event={event}
          openBlockedBy={openBlockedBy}
          tiebreaker={tiebreaker}
          tierCount={tierCount}
        />
      );
    case ContestStatus.OPEN:
      return contest.contestType === ContestType.RANDOM_DRAW
        ? <DrawOpenCard contest={contest} event={event} leagueCode={leagueCode} />
        : (
          <OpenCard
            contest={contest}
            event={event}
            leagueCode={leagueCode}
            squadsYetToEnter={squadsYetToEnter}
            teamCount={teamCount}
          />
        );
    case ContestStatus.ACTIVE:
      return <PlayedCard contest={contest} isFinal={false} leagueCode={leagueCode} />;
    case ContestStatus.COMPLETED:
      return <PlayedCard contest={contest} isFinal leagueCode={leagueCode} />;
  }
}
