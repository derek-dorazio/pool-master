import { displayString } from '@poolmaster/shared/display-strings';
import { ContestStatus, ContestType, sportVocabulary } from '@poolmaster/shared/domain';
import type { ContestDto, ContestManagementDetailDto, SportEventDto } from '@/lib/api';
import {
  buildLeagueContestPath,
} from '@/features/leagues/league-routing';
import {
  CheckList,
  LinkButton,
  Notice,
  formatCount,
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
  scoring,
  tiebreaker,
  tierCount,
}: {
  configuration: ContestManagementDetailDto['configuration'];
  contest: ContestDto;
  event: SportEventDto;
  openBlockedBy: ContestManagementDetailDto['openBlockedBy'];
  scoring: ContestManagementDetailDto['scoring'];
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
            scoring={scoring}
            surface="inverse"
            tiebreaker={tiebreaker}
            tierCount={tierCount}
          />
        </>
      )}
      help={`Only commissioners can see it until it's open. Once it's open, members can enter until the ${sportVocabulary(event.sport).eventStart}, and these settings can't change.`}
      status={contest.status}
      title={isReady ? 'Ready to open to the league' : 'Not ready to open yet'}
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
  teamCount,
}: {
  contest: ContestDto;
  event: SportEventDto;
  leagueCode: string;
  teamCount: number;
}) {
  const displayPreferences = useDisplayPreferences();
  const { locale } = displayPreferences;
  const entered = enteredTeams(contest);

  return (
    <LifecyclePanel
      actions={<ViewInLeagueLink contestId={contest.id} leagueCode={leagueCode} />}
      help={contest.startsAt
        ? `Entries close at the ${sportVocabulary(event.sport).eventStart}, ${formatDateTimeDisplay(contest.startsAt, displayPreferences)}. The contest goes live then and is final when the event ends.`
        : `Entries close at the ${sportVocabulary(event.sport).eventStart}. The contest goes live then and is final when the event ends.`}
      stats={entered
        ? [
          { label: 'Entries', testId: 'contest-stat-entries', value: formatNumber(entered.submittedEntryCount, locale) },
          { label: 'Yet to enter', testId: 'contest-stat-teams-to-go', value: formatNumber(Math.max(teamCount - entered.teamCount, 0), locale) },
          { label: 'Until close', testId: 'contest-stat-until-close', value: contest.startsAt ? formatTimeUntil(contest.startsAt) : displayString('word.notScheduled') },
        ]
        : undefined}
      status={contest.status}
      title={entered ? `${formatNumber(entered.teamCount, locale)} of ${formatNumber(teamCount, locale)} members have entered` : 'Members can enter now'}
    />
  );
}

function ViewInLeagueLink({ contestId, leagueCode }: { contestId: string; leagueCode: string }) {
  return (
    <LinkButton data-testid="contest-view-in-league" to={buildLeagueContestPath(leagueCode, contestId)} variant="inverse">
      View in league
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
  const untilStart = { label: 'Until it starts', testId: 'contest-stat-until-close', value: contest.startsAt ? formatTimeUntil(contest.startsAt) : displayString('word.notScheduled') };

  if (drawnAt) {
    return (
      <LifecyclePanel
        actions={<ViewInLeagueLink contestId={contest.id} leagueCode={leagueCode} />}
        help={`Every entry has its ${participant.many}, and everyone in the league can see who drew whom. Entries are closed, and the contest goes live at the ${eventStart}, ${startsAt}.`}
        stats={[
          { label: 'Drawn', testId: 'contest-draw-ran', value: formatDateTimeDisplay(drawnAt, displayPreferences) },
          untilStart,
        ]}
        status={contest.status}
        title="The draw has run"
      />
    );
  }

  return (
    <LifecyclePanel
      actions={(
        <>
          {drawState.data && entryCount !== undefined ? (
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
      help={`Run the draw once everyone has entered, before the ${eventStart}, ${startsAt}. It deals each entry its ${participant.many} at random, enters every entry and closes entries.`}
      stats={entryCount === undefined
        ? undefined
        : [{ label: 'Entries', testId: 'contest-stat-entries', value: formatNumber(entryCount, displayPreferences.locale) }, untilStart]}
      status={contest.status}
      title={entryCount === undefined ? 'Members can enter now' : `${formatCount(entryCount, 'entry', displayPreferences.locale, 'entries')} waiting for the draw`}
    >
      {drawState.isError ? (
        <Notice data-testid="contest-draw-state-error" tone="danger">
          We couldn&apos;t check whether the draw has run. Try again in a moment.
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
          {isFinal ? 'See the results' : 'Full leaderboard'}
        </LinkButton>
      )}
      stats={entered
        ? [
          { label: 'Entries', testId: 'contest-stat-entries', value: formatNumber(entered.submittedEntryCount, locale) },
          { label: 'Entered', testId: 'contest-stat-teams', value: formatNumber(entered.teamCount, locale) },
        ]
        : undefined}
      status={contest.status}
      title={isFinal ? 'The event is over and the standings are final' : 'The event is under way'}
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
  scoring,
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
  /** The contest's scoring, the API's: a set-up contest's preview counts picks by its pick basis. */
  scoring: ContestManagementDetailDto['scoring'];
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
          scoring={scoring}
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
            teamCount={teamCount}
          />
        );
    case ContestStatus.ACTIVE:
      return <PlayedCard contest={contest} isFinal={false} leagueCode={leagueCode} />;
    case ContestStatus.COMPLETED:
      return <PlayedCard contest={contest} isFinal leagueCode={leagueCode} />;
  }
}
