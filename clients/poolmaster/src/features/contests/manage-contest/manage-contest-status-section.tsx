import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { assertNever, ContestStatus, formatParticipantCount, sportVocabulary } from '@poolmaster/contract';
import type { ContestDetailDto, ContestManagementDetailDto, SportEventDto } from '@/lib/api';
import type { AsOf } from '@/lib/timed-read';
import { pathTo } from '@/features/app-shell/navigation/pages';
import {
  Button,
  CheckList,
  LinkButton,
  Notice,
  QueryState,
  Text,
  formatAndList,
  formatDateTimeDisplay,
  formatNumber,
  useDisplayPreferences,
  type CheckItem,
  type StatedRefusal,
} from '@/features/shared/ui';
import { LifecyclePanel, type LifecycleStat } from '../components';
import { runDrawWrite } from '../contest-lifecycle-writes';
import { OpenContestAction } from '../open-contest-action';
import { PickPreviewAction } from '../pick-preview-dialog';
import { useContestDrawState } from '../use-contest-draw';

/**
 * What must hold before a contest can open to its league: the API's `openBlockedBy` (#2015, #2672),
 * the same rule the Open action applies, in its own words. Once nothing holds it back, its field's
 * size and tiers, and when its entries close, once the read the days count from has answered.
 */
function readinessChecks(event: SportEventDto, { locksAt, openBlockedBy }: { locksAt: string | null; openBlockedBy: ContestManagementDetailDto['openBlockedBy'] }, asOf: AsOf | null): CheckItem[] {
  const canOpen = { id: 'can-open', isMet: openBlockedBy === null, testId: 'contest-readiness-can-open' };
  if (openBlockedBy !== null) return [{ ...canOpen, label: enumLabel('ContestOpeningReason', openBlockedBy) }];
  // The field's size is the API's count of its rows (#2047); the word is the sport's own.
  const field = formatParticipantCount(event.participantCount, sportVocabulary(event.sport).participant);
  const tiers = displayString('page.contests.readyTiers', { count: event.tierCount });
  return [
    { id: 'field', isMet: true, label: event.tierCount > 0 ? displayString('page.contests.readyFieldInTiers', { field, tiers }) : field, testId: 'contest-readiness-field' },
    ...(locksAt === null
      ? [{ ...canOpen, label: displayString('word.opensOnceGameTimeSet') }]
      : asOf === null ? [] : [{ ...canOpen, label: displayString('page.contests.readyEntriesClose'), until: { at: locksAt, asOf } }]),
  ];
}

/** A contest in Set up: its checks, Open to league and Preview contest entry. */
function NotOpenCard({
  asOf,
  changeRefusal,
  configuration,
  contest,
  event,
  openBlockedBy,
  previewRefusal,
  tiebreaker,
}: {
  asOf: AsOf | null;
  changeRefusal: StatedRefusal | null;
  configuration: ContestManagementDetailDto['configuration'];
  contest: ContestDetailDto;
  event: SportEventDto;
  openBlockedBy: ContestManagementDetailDto['openBlockedBy'];
  previewRefusal: ContestManagementDetailDto['previewRefusal'];
  tiebreaker: ContestManagementDetailDto['tiebreaker'];
}) {
  return (
    <LifecyclePanel
      actions={(
        <>
          <OpenContestAction contestId={contest.id} leagueId={contest.leagueId} refusal={changeRefusal} />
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
      title={openBlockedBy === null ? displayString('page.contests.statusReady') : displayString('page.contests.statusNotReady')}
    >
      <CheckList items={readinessChecks(event, { locksAt: contest.locksAt, openBlockedBy }, asOf)} surface="inverse" testId="contest-readiness-checks" />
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
    <LinkButton data-testid="contest-view-in-league" to={pathTo('contest', { leagueCode, contestId })} variant="inverse">
      {displayString('page.contests.statusViewInLeague')}
    </LinkButton>
  );
}

/** An open random-draw contest once its draw has run: when it ran, and that entries are closed. */
function DrawnCard({ asOf, contest, leagueCode }: { asOf: AsOf | null; contest: ContestDetailDto & { drawnAt: string }; leagueCode: string }) {
  const displayPreferences = useDisplayPreferences();
  return (
    <LifecyclePanel
      actions={<ViewInLeagueLink contestId={contest.id} leagueCode={leagueCode} />}
      help={displayString('page.contests.statusDrawnHelp', { participants: sportVocabulary(contest.sport).participant.many, locksAt: lockWords(contest, displayPreferences) })}
      stats={[
        { label: displayString('page.contests.statusDrawn'), testId: 'contest-draw-ran', value: formatDateTimeDisplay(contest.drawnAt, displayPreferences) },
        untilCloseStat(contest, asOf),
      ]}
      status={contest.status}
      title={displayString('page.contests.statusDrawHasRun')}
    />
  );
}

/** When entries close, the draw runs and the contest goes live: the contest's own lock, the API's (#3079). */
function lockWords({ locksAt }: Pick<ContestDetailDto, 'locksAt'>, displayPreferences: ReturnType<typeof useDisplayPreferences>) {
  return locksAt ? formatDateTimeDisplay(locksAt, displayPreferences) : displayString('word.notScheduledYet');
}

/**
 * An open random-draw contest not yet drawn: the entries waiting for the commissioner's draw, as
 * the draw's own read lists them, and Run draw while the API says it can run (`drawOpen`, #2854).
 */
function WaitingForDrawCard({ asOf, changeRefusal, contest, leagueCode, nobodyHasEntered }: { asOf: AsOf | null; changeRefusal: StatedRefusal | null; contest: ContestDetailDto; leagueCode: string; nobodyHasEntered: boolean }) {
  const displayPreferences = useDisplayPreferences();
  const drawState = useContestDrawState(contest.id);
  const { participant } = sportVocabulary(contest.sport);
  return (
    <QueryState error={displayString('page.contests.statusDrawStateFailed')} query={drawState} size="tile" testId="contest-draw-state">
      {({ drawOpen, entries, rosterSize }) => (
        <LifecyclePanel
          actions={(
            <>
              {drawOpen ? (
                <Button
                  action={{
                    write: runDrawWrite,
                    request: { path: { contestId: contest.id } },
                    shown: { entries: displayString('page.contests.drawEntries', { count: entries.length }), picks: formatParticipantCount(rosterSize, participant) },
                  }}
                  data-action="run-draw"
                  data-testid="contest-run-draw"
                  refusal={changeRefusal}
                >
                  {displayString('page.contests.drawRun')}
                </Button>
              ) : null}
              <ViewInLeagueLink contestId={contest.id} leagueCode={leagueCode} />
            </>
          )}
          help={displayString('page.contests.statusDrawHelp', { locksAt: lockWords(contest, displayPreferences), participants: participant.many })}
          stats={[
            { label: displayString('page.contests.statusEntries'), testId: 'contest-stat-entries', value: formatNumber(entries.length, displayPreferences.locale) },
            untilCloseStat(contest, asOf),
          ]}
          status={contest.status}
          title={displayString('page.contests.statusWaitingForDraw', { count: entries.length })}
        >
          {nobodyHasEntered ? <NobodyHasEnteredNotice locksAt={contest.locksAt} /> : null}
        </LifecyclePanel>
      )}
    </QueryState>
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
        <LinkButton data-testid="contest-status-leaderboard" to={pathTo('contest', { leagueCode, contestId: contest.id })} variant="inverse">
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
export function ManageContestStatusSection({
  asOf,
  changeRefusal,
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
  /** Why the league takes no change now, the API's: it holds Open to league and Run draw. */
  changeRefusal: StatedRefusal | null;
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
          changeRefusal={changeRefusal}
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
      if (!contest.membersPick) {
        const { drawnAt } = contest;
        return drawnAt === null
          ? <WaitingForDrawCard asOf={asOf} changeRefusal={changeRefusal} contest={contest} leagueCode={leagueCode} nobodyHasEntered={nobodyHasEntered} />
          : <DrawnCard asOf={asOf} contest={{ ...contest, drawnAt }} leagueCode={leagueCode} />;
      }
      return (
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
    default:
      return assertNever(contest.status, 'contest status');
  }
}
