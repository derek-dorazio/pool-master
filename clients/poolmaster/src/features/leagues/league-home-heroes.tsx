import { displayString } from '@poolmaster/contract/display-strings';
import { ContestStatus, formatContestTypeName } from '@poolmaster/contract';
import type { ContestSummaryDto, ContestTopStandingsResponse } from '@/lib/api';
import type { AsOf } from '@/lib/timed-read';
import { describeContestNextStep, describeOpenSlotPicks } from '@/features/contests/my-contest-entry';
import { firstEntryAction, StartEntryButton } from '@/features/contests/components';
import { myContestEntriesOf, type MyContestEntries } from '@/features/contests/use-contest-entries';
import { useContestTopStandingsQuery } from '@/features/contests/use-contest-leaderboard';
import {
  HeroTile,
  LinkButton,
  QueryState,
  Text,
  Tile,
  TimeUntil,
  formatDateTimeDisplay,
  formatNumber,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { buildLeagueContestPath } from './league-routing';

/**
 * League Home's hero tiles (#1763): up to three contests that matter now, in one row on a
 * computer and stacked on a phone. A live contest is a navy tile with a red top edge; one taking
 * entries is navy with a gold edge and a gold countdown. A tap anywhere outside a hero's buttons
 * opens the contest page.
 */
export function ContestHeroes({
  asOf,
  contests,
  focusContestId,
  hasTeam,
  leagueCode,
  myEntries,
}: {
  /** When the contests were answered, which a countdown counts from. */
  asOf: AsOf | null;
  /** The heroes, in order, one to three. */
  contests: readonly ContestSummaryDto[];
  focusContestId: string | null;
  hasTeam: boolean;
  leagueCode: string;
  myEntries: MyContestEntries;
}) {
  return (
    <div className={`grid items-stretch gap-4 ${HERO_COLUMNS[contests.length] ?? HERO_COLUMNS[3]}`} data-testid="league-home-heroes">
      {contests.map((contest) => contest.status === ContestStatus.ACTIVE ? (
        <LiveHero
          contest={contest}
          isHighlighted={contest.id === focusContestId}
          key={contest.id}
          leagueCode={leagueCode}
          myEntries={myEntries}
        />
      ) : (
        <OpenHero
          contest={contest}
          hasTeam={hasTeam}
          isHighlighted={contest.id === focusContestId}
          key={contest.id}
          leagueCode={leagueCode}
          myEntries={myEntries}
          asOf={asOf}
        />
      ))}
    </div>
  );
}

/** One row on a computer whatever the count: a lone hero takes the whole row, two or three share it. */
const HERO_COLUMNS: Record<number, string> = {
  1: '',
  2: 'md:grid-cols-2',
  3: 'md:grid-cols-2 lg:grid-cols-3',
};

/**
 * A live contest's hero: LIVE, its name, the top three plus each of the viewer's own rows, and the
 * Leaderboard button. A viewer not in it sees the top three alone. Each live hero asks
 * for its own, one request per hero.
 */
function LiveHero({
  contest,
  isHighlighted,
  leagueCode,
  myEntries,
}: {
  contest: ContestSummaryDto;
  isHighlighted: boolean;
  leagueCode: string;
  myEntries: MyContestEntries;
}) {
  const testId = `league-home-hero-${contest.id}`;
  const standings = useContestTopStandingsQuery(contest.id);
  const mine = myContestEntriesOf(myEntries.entries, contest.id);
  // A viewer with no entry in it watches it (the approved mock); one in it reads their leaderboard.
  const isIn = mine.length > 0;

  // A contest picked week by week still asks for the week taking picks now (#2641).
  const weekPicks = myEntries.state === 'ready' ? describeOpenSlotPicks(leagueCode, contest.id, mine) : null;

  return (
    <HeroTile
      actions={(
        <>
          {weekPicks ? <LinkButton data-action="week-picks" data-testid={`${testId}-week-picks`} size="sm" to={weekPicks.to}>{weekPicks.label}</LinkButton> : null}
          <LinkButton data-testid={`${testId}-leaderboard`} size="sm" to={buildLeagueContestPath(leagueCode, contest.id)} variant={weekPicks ? 'inverse' : undefined}>
            {isIn ? displayString('page.leagues.homeHeroesLeaderboard') : displayString('page.leagues.homeHeroesWatch')}
          </LinkButton>
        </>
      )}
      edge="live"
      eyebrow={{ kind: 'status', enumName: 'ContestStatus', value: contest.status }}
      isHighlighted={isHighlighted}
      testId={testId}
      title={contest.name}
      to={buildLeagueContestPath(leagueCode, contest.id)}
    >
      {/* The standings sit on the deeper navy, so the shared states read on it as on a card. */}
      {/* A contest whose board ranks no entries (a squares grid) has none to show. */}
      {standings.data?.ranksEntries !== false ? (
        <Tile data-testid={`${testId}-standings`} padding="none" variant="inverseDeep">
          <div className="relative">
            <QueryState
              empty={displayString('page.leagues.homeHeroesNoSubmittedEntries')}
              error={displayString('page.leagues.homeHeroesWeCouldnT')}
              isEmpty={(top) => !top.entries.length}
              loading={displayString('page.leagues.homeHeroesLoadingStandings')}
              query={standings}
              rows={3}
            >
              {(top) => (
                <ol className="divide-y divide-inverse-border">
                  {top.entries.map((row) => <HeroStandingRow key={row.entryId} row={row} testId={testId} />)}
                </ol>
              )}
            </QueryState>
          </div>
        </Tile>
      ) : null}
    </HeroTile>
  );
}

function HeroStandingRow({ row, testId }: { row: ContestTopStandingsResponse['entries'][number]; testId: string }) {
  return (
    <li
      className={`flex items-center justify-between gap-3 px-3 py-1.5 ${row.isMine ? 'bg-on-inverse-hover' : ''}`}
      data-mine={row.isMine || undefined}
      data-testid={`${testId}-standing-${row.entryId}`}
    >
      <Text truncate weight={row.isMine ? 'semibold' : undefined}>
        {displayString(row.isMine ? 'page.leagues.homeHeroesStandingRowMine' : 'page.leagues.homeHeroesStandingRow', { position: row.displayPosition ?? '–', name: row.name })}
      </Text>
      <Text variant="value" tone="inherit" weight={row.isMine ? 'semibold' : undefined}>{row.totalText ?? '–'}</Text>
    </li>
  );
}

/**
 * A contest taking entries: "Open for entries" and its kind, its name, when entries close and a
 * countdown, then the viewer's next step in gold (Make your picks, or Edit picks and Add entry),
 * View contest, and a muted note: how many have entered, or which of the viewer's entries is in.
 */
function OpenHero({
  asOf,
  contest,
  hasTeam,
  isHighlighted,
  leagueCode,
  myEntries,
}: {
  asOf: AsOf | null;
  contest: ContestSummaryDto;
  hasTeam: boolean;
  isHighlighted: boolean;
  leagueCode: string;
  myEntries: MyContestEntries;
}) {
  const displayPreferences = useDisplayPreferences();
  const testId = `league-home-hero-${contest.id}`;
  const mine = myContestEntriesOf(myEntries.entries, contest.id);
  const step = describeContestNextStep({
    contest,
    entriesState: myEntries.state,
    hasTeam,
    leagueCode,
    mine,
  });
  // The contest's lock, the one deadline every screen shows (#3079).
  const closesAt = contest.locksAt ?? null;
  // How many have entered is on the contest's own page, which lists them (#3980).
  const note = step.kind === 'note'
    ? step.note
    : step.kind === 'entered'
      ? mine.length === 1 && mine[0] ? displayString('page.leagues.homeHeroesEntryIn', { name: mine[0].name }) : displayString('page.leagues.homeHeroesEntriesIn', { n: formatNumber(mine.length, displayPreferences.locale) })
      : null;

  return (
    <HeroTile
      actions={(
        <>
          {step.kind === 'start' ? (
            <StartEntryButton action={firstEntryAction(contest.membersPick)} contest={contest} label={contest.membersPick ? displayString('page.leagues.homeHeroesMakeYourPicks') : displayString('page.leagues.homeHeroesJoinTheDraw')} leagueCode={leagueCode} size="sm" testId={`${testId}-make-picks`} />
          ) : step.kind === 'entered' ? (
            <>
              {step.edit ? <LinkButton data-action="edit-picks" data-testid={`${testId}-edit-picks`} size="sm" to={step.edit.to}>{step.edit.label}</LinkButton> : null}
              {step.offersAddEntry ? (
                <StartEntryButton action="add-entry" contest={contest} label={displayString('page.leagues.homeHeroesAddEntry')} leagueCode={leagueCode} size="sm" testId={`${testId}-add-entry`} variant="inverse" />
              ) : null}
            </>
          ) : null}
          {/* The contest page, in plain sight (#3438): who else is in, and the rules. */}
          <LinkButton data-testid={`${testId}-view`} size="sm" to={buildLeagueContestPath(leagueCode, contest.id)} variant="inverse">
            {displayString('page.leagues.homeHeroesViewContest')}
          </LinkButton>
          {note ? <Text data-testid={`${testId}-note`} tone="onInverseMuted">{note}</Text> : null}
        </>
      )}
      edge="open"
      eyebrow={displayString('page.leagues.homeHeroesOpenForEntries', { contestType: formatContestTypeName(contest.contestType) })}
      isHighlighted={isHighlighted}
      testId={testId}
      title={contest.name}
      to={buildLeagueContestPath(leagueCode, contest.id)}
    >
      {closesAt ? (
        <>
          <Text data-testid={`${testId}-closes`} tone="onInverseMuted">
            {displayString('page.leagues.homeHeroesEntriesClose', { when: formatDateTimeDisplay(closesAt, displayPreferences) })}
          </Text>
          <TimeUntil asOf={asOf} form="boxes" label={displayString('page.leagues.homeHeroesEntriesCloseIn')} testId={`${testId}-countdown`} tone="inverseAccent" until={closesAt} />
        </>
      ) : (
        <Text data-testid={`${testId}-closes`} tone="onInverseMuted">{displayString('word.opensOnceGameTimeSet')}</Text>
      )}
    </HeroTile>
  );
}
