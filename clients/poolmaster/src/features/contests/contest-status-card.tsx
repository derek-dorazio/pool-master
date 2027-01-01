import { displayString } from '@poolmaster/contract/display-strings';
import { ContestStatus, sportVocabulary } from '@poolmaster/contract';
import type { ContestDetailDto, ContestManagementDetailDto, SportEventDto } from '@/lib/api';
import type { AsOf } from '@/lib/timed-read';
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
import { LifecyclePanel, type LifecycleStat } from './lifecycle-panel';
import { OpenContestAction } from './open-contest-action';
import { PickPreviewAction } from './pick-preview-dialog';
import { getContestReadinessChecks } from './contest-readiness';
import { RunDrawAction } from './run-draw-action';
import { useContestDrawState } from './use-contest-draw';

function NotOpenCard({
  asOf,
  configuration,
  contest,
  event,
  openBlockedBy,
  previewRefusal,
  tiebreaker,
}: {
  asOf: AsOf | null;
  configuration: ContestManagementDetailDto['configuration'];
  contest: ContestDetailDto;
  event: SportEventDto;
  openBlockedBy: ContestManagementDetailDto['openBlockedBy'];
  previewRefusal: ContestManagementDetailDto['previewRefusal'];
  tiebreaker: ContestManagementDetailDto['tiebreaker'];
}) {
  const checks = getContestReadinessChecks(event, { openBlockedBy, locksAt: contest.locksAt }, asOf);
  const isReady = checks.every((check) => check.isMet);

  return (
    <LifecyclePanel
      actions={(
        <>
          <OpenContestAction contestId={contest.id} leagueId={contest.leagueId} />
          {/* A dialog, never the member page: members cannot see a contest until it is open. */}
          <PickPreviewAction
            configuration={configuration}
            contestName={contest.name}
            event={event}
            leagueId={contest.leagueId}
            participant={sportVocabulary(event.sport).participant}
            previewRefusal={previewRefusal}
            rulesError={null}
            scoring={configuration.scoring}
            surface="inverse"
            tiebreaker={tiebreaker}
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
          until: check.until,
          testId: `contest-readiness-${check.id}`,
        }))}
        surface="inverse"
        testId="contest-readiness-checks"
      />
    </LifecyclePanel>
  );
}

/** How long until entries close, "Closed" once the API says the contest takes none (`entriesOpen`). */
function untilCloseStat({ entriesOpen, locksAt }: Pick<ContestDetailDto, 'entriesOpen' | 'locksAt'>, asOf: AsOf | null): LifecycleStat {
  const stat = { label: displayString('page.contests.statusUntilClose'), testId: 'contest-stat-until-close' };
  if (!locksAt) return { ...stat, value: displayString('word.notScheduled') };
  return entriesOpen ? { ...stat, until: { at: locksAt, asOf } } : { ...stat, value: displayString('page.contests.readyClosed') };
}

/** Told while entries can still come in (#3455): no entry has entered, the API's answer, and the lock it sends. */
function NobodyHasEnteredNotice({ locksAt }: { locksAt: ContestDetailDto['locksAt'] }) {
  const displayPreferences = useDisplayPreferences();
  return (
    <Notice data-testid="contest-nobody-has-entered" tone="warning">
      {locksAt
        ? displayString('page.contests.statusNobodyHasEnteredAt', { locksAt: formatDateTimeDisplay(locksAt, displayPreferences) })
        : displayString('page.contests.statusNobodyHasEntered')}
    </Notice>
  );
}

function OpenCard({
  asOf,
  contest,
  event,
  leagueCode,
  nobodyHasEntered,
  squadsYetToEnter,
}: {
  asOf: AsOf | null;
  contest: ContestDetailDto;
  event: SportEventDto;
  leagueCode: string;
  nobodyHasEntered: boolean;
  squadsYetToEnter: ContestManagementDetailDto['squadsYetToEnter'];
}) {
  const displayPreferences = useDisplayPreferences();
  const { locale } = displayPreferences;

  return (
    <LifecyclePanel
      actions={<ViewInLeagueLink contestId={contest.id} leagueCode={leagueCode} />}
      help={contest.locksAt
        ? displayString('page.contests.statusOpenHelpAt', { eventStart: sportVocabulary(event.sport).eventStart, locksAt: formatDateTimeDisplay(contest.locksAt, displayPreferences) })
        : displayString('page.contests.statusOpenHelp', { eventStart: sportVocabulary(event.sport).eventStart })}
      stats={[
        { label: displayString('page.contests.statusYetToEnter'), testId: 'contest-stat-teams-to-go', value: formatNumber(squadsYetToEnter.length, locale) },
        untilCloseStat(contest, asOf),
      ]}
      status={contest.status}
      title={displayString('page.contests.statusMembersCanEnter')}
    >
      {nobodyHasEntered ? <NobodyHasEnteredNotice locksAt={contest.locksAt} /> : null}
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
  asOf,
  contest,
  event,
  leagueCode,
  nobodyHasEntered,
}: {
  asOf: AsOf | null;
  contest: ContestDetailDto;
  event: SportEventDto;
  leagueCode: string;
  nobodyHasEntered: boolean;
}) {
  const displayPreferences = useDisplayPreferences();
  const drawState = useContestDrawState(contest.id);
  // The entries the draw deals to, as its own read lists them: none is submitted before it runs.
  const entryCount = drawState.data?.entries.length;
  const drawnAt = contest.drawnAt;

  const { participant } = sportVocabulary(event.sport);
  // The contest's lock is the API's (#3079): entries close, the draw runs and the contest goes live then; none until it is set.
  const locksAt = contest.locksAt ? formatDateTimeDisplay(contest.locksAt, displayPreferences) : displayString('word.notScheduledYet');
  const untilClose = untilCloseStat(contest, asOf);

  if (drawnAt) {
    return (
      <LifecyclePanel
        actions={<ViewInLeagueLink contestId={contest.id} leagueCode={leagueCode} />}
        help={displayString('page.contests.statusDrawnHelp', { participants: participant.many, locksAt })}
        stats={[
          { label: displayString('page.contests.statusDrawn'), testId: 'contest-draw-ran', value: formatDateTimeDisplay(drawnAt, displayPreferences) },
          untilClose,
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
      help={displayString('page.contests.statusDrawHelp', { locksAt, participants: participant.many })}
      stats={entryCount === undefined
        ? undefined
        : [{ label: displayString('page.contests.statusEntries'), testId: 'contest-stat-entries', value: formatNumber(entryCount, displayPreferences.locale) }, untilClose]}
      status={contest.status}
      title={entryCount === undefined ? displayString('page.contests.statusMembersCanEnter') : displayString('page.contests.statusWaitingForDraw', { count: entryCount })}
    >
      {nobodyHasEntered ? <NobodyHasEnteredNotice locksAt={contest.locksAt} /> : null}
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
  contest: ContestDetailDto;
  isFinal: boolean;
  leagueCode: string;
}) {
  return (
    <LifecyclePanel
      actions={(
        <LinkButton data-testid="contest-status-leaderboard" to={buildLeagueContestPath(leagueCode, contest.id)} variant="inverse">
          {isFinal ? displayString('page.contests.statusSeeResults') : displayString('page.contests.statusFullLeaderboard')}
        </LinkButton>
      )}
      status={contest.status}
      title={isFinal ? displayString('page.contests.statusFinal') : displayString('page.contests.statusUnderWay')}
    />
  );
}

/**
 * What a contest needs from its commissioner now, by status: before opening, the readiness checks,
 * Open to league and Preview contest entry; while open, which teams are yet to enter (or, for a random draw, Run draw
 * and then when it ran); once live or final, the way to
 * its leaderboard.
 */
export function ContestStatusCard({
  asOf,
  configuration,
  contest,
  event,
  leagueCode,
  nobodyHasEntered,
  openBlockedBy,
  previewRefusal,
  squadsYetToEnter,
  tiebreaker,
}: {
  /** When the contest was last checked, which its closing time counts from. */
  asOf: AsOf | null;
  /** The contest's saved rules: a set-up contest previews its entry from them. */
  configuration: ContestManagementDetailDto['configuration'];
  contest: ContestDetailDto;
  event: SportEventDto;
  leagueCode: string;
  /** Whether an open contest has no entered entry, the API's (#3455). */
  nobodyHasEntered: ContestManagementDetailDto['nobodyHasEntered'];
  /** What holds a set-up contest's Open back now, the API's (#2015); null when it can open. */
  openBlockedBy: ContestManagementDetailDto['openBlockedBy'];
  /** Why a set-up contest's picks cannot be previewed now, the API's; null when they can. */
  previewRefusal: ContestManagementDetailDto['previewRefusal'];
  /** The teams an open contest is still waiting on, the API's (#3437). */
  squadsYetToEnter: ContestManagementDetailDto['squadsYetToEnter'];
  /** The contest's tiebreaker, the API's: a set-up contest's preview takes guesses in its range. */
  tiebreaker: ContestManagementDetailDto['tiebreaker'];
}) {
  switch (contest.status) {
    case ContestStatus.DRAFT:
      return (
        <NotOpenCard
          asOf={asOf}
          configuration={configuration}
          contest={contest}
          event={event}
          openBlockedBy={openBlockedBy}
          previewRefusal={previewRefusal}
          tiebreaker={tiebreaker}
        />
      );
    case ContestStatus.OPEN:
      // Where members do not pick, as the API says (`membersPick`), the open card is the draw's.
      return !contest.membersPick
        ? <DrawOpenCard asOf={asOf} contest={contest} event={event} leagueCode={leagueCode} nobodyHasEntered={nobodyHasEntered} />
        : (
          <OpenCard
            asOf={asOf}
            contest={contest}
            event={event}
            leagueCode={leagueCode}
            nobodyHasEntered={nobodyHasEntered}
            squadsYetToEnter={squadsYetToEnter}
          />
        );
    case ContestStatus.ACTIVE:
      return <PlayedCard contest={contest} isFinal={false} leagueCode={leagueCode} />;
    case ContestStatus.COMPLETED:
      return <PlayedCard contest={contest} isFinal leagueCode={leagueCode} />;
  }
}
