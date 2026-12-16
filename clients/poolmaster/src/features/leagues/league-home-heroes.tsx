import { displayString } from '@poolmaster/contract/display-strings';
import { contestBoardOf } from '@/features/contests/contest-board';
import { ContestStatus, formatContestTypeName } from '@poolmaster/contract';
import type { ContestDto } from '@/lib/api';
import { describeContestNextStep, describeOpenSlotPicks } from '@/features/contests/my-contest-entry';
import { firstEntryAction } from '@/features/contests/start-entry-action';
import { StartEntryButton } from '@/features/contests/start-entry-button';
import type { MyContestEntries } from '@/features/contests/use-contest-entries';
import {
  useBracketLeaderboardQuery,
  useContestLeaderboardQuery,
  usePickEmLeaderboardQuery,
  useSurvivorLeaderboardQuery,
} from '@/features/contests/use-contest-leaderboard';
import {
  Countdown,
  Eyebrow,
  HeroTile,
  LinkButton,
  QueryState,
  StatusBadge,
  Text,
  Tile,
  cn,
  formatDateTimeDisplay,
  formatNumber,
  formatPlace,
  useDisplayPreferences,
} from '@/features/shared/ui';
import {
  buildBracketTopStandings,
  buildPickEmTopStandings,
  buildSurvivorTopStandings,
  buildTopStandings,
  describeLiveProgress,
  type StandingRow,
  type TopStandings,
} from './league-home';
import { buildLeagueContestPath } from './league-routing';

/**
 * League Home's hero tiles (#1763): up to three contests that matter now, in one row on a
 * computer and stacked on a phone. A live contest is a navy tile with a red top edge; one taking
 * entries is navy with a gold edge and a gold countdown. A tap anywhere outside a hero's buttons
 * opens the contest page.
 */
export function ContestHeroes({
  contests,
  focusContestId,
  hasTeam,
  leagueCode,
  myEntries,
  mySquadId,
  now,
}: {
  /** The heroes, in order, one to three. */
  contests: readonly ContestDto[];
  focusContestId: string | null;
  hasTeam: boolean;
  leagueCode: string;
  myEntries: MyContestEntries;
  mySquadId: string | null;
  now: Date;
}) {
  return (
    <div className={cn('grid items-stretch gap-4', HERO_COLUMNS[contests.length] ?? HERO_COLUMNS[3])} data-testid="league-home-heroes">
      {contests.map((contest) => contest.status === ContestStatus.ACTIVE ? (
        <LiveHero
          contest={contest}
          isHighlighted={contest.id === focusContestId}
          key={contest.id}
          leagueCode={leagueCode}
          myEntries={myEntries}
          mySquadId={mySquadId}
        />
      ) : (
        <OpenHero
          contest={contest}
          hasTeam={hasTeam}
          isHighlighted={contest.id === focusContestId}
          key={contest.id}
          leagueCode={leagueCode}
          myEntries={myEntries}
          now={now}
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
 * A live contest's top standings, read from its own board as the contest page reads it (#2616): a
 * lineup contest's leaderboard, or a bracket's, a pick'em's or a survivor's own. Only the board the
 * contest has is asked, and a squares grid, which ranks no entries, has none.
 */
function useHeroStandings(contest: ContestDto, mySquadId: string | null): { standings: TopStandings | null; isError: boolean; refetch: () => unknown } | null {
  const board = contestBoardOf(contest.contestType);
  const rosterQuery = useContestLeaderboardQuery(contest.id, contest.status, { enabled: board === 'lineup' });
  const bracketQuery = useBracketLeaderboardQuery(contest.id, contest.status, { enabled: board === 'bracket' });
  const pickEmQuery = usePickEmLeaderboardQuery(contest.id, contest.status, { enabled: board === 'pickEm' });
  const survivorQuery = useSurvivorLeaderboardQuery(contest.id, contest.status, { enabled: board === 'survivor' });
  switch (board) {
    case 'bracket':
      return { standings: bracketQuery.data ? buildBracketTopStandings(bracketQuery.data, mySquadId) : null, isError: bracketQuery.isError, refetch: bracketQuery.refetch };
    case 'pickEm':
      return { standings: pickEmQuery.data ? buildPickEmTopStandings(pickEmQuery.data, mySquadId) : null, isError: pickEmQuery.isError, refetch: pickEmQuery.refetch };
    case 'survivor':
      return { standings: survivorQuery.data ? buildSurvivorTopStandings(survivorQuery.data, mySquadId) : null, isError: survivorQuery.isError, refetch: survivorQuery.refetch };
    case 'squares':
      return null;
    case 'lineup':
      return { standings: rosterQuery.data ? buildTopStandings(rosterQuery.data, mySquadId) : null, isError: rosterQuery.isError, refetch: rosterQuery.refetch };
  }
}

/**
 * A live contest's hero: LIVE and its progress, its name, the viewer's best place in big type
 * with how many entered and its total, then the top three plus each of the viewer's own rows, and
 * the Leaderboard button. A viewer not in it sees the top three alone. Each live hero reads its
 * own leaderboard, one request per hero.
 */
function LiveHero({
  contest,
  isHighlighted,
  leagueCode,
  myEntries,
  mySquadId,
}: {
  contest: ContestDto;
  isHighlighted: boolean;
  leagueCode: string;
  myEntries: MyContestEntries;
  mySquadId: string | null;
}) {
  const { locale } = useDisplayPreferences();
  const testId = `league-home-hero-${contest.id}`;
  // Each contest's standings come from its own board (#2616), the choice the contest page makes:
  // a squares grid has no ranked standings, so its hero shows none.
  const heroStandings = useHeroStandings(contest, mySquadId);
  const standings = heroStandings?.standings ?? null;
  const bestPlace = myEntries.bestPlaceByContestId.get(contest.id);
  const myBestRow = standings && bestPlace
    ? [...standings.rows, ...standings.myRowsBelow].find((row) => row.entryId === bestPlace.entryId)
    : undefined;
  // The contest list counts its progress (#1782): no games read here.
  const progress = describeLiveProgress(contest, locale);
  // A viewer with no entry in it watches it (the approved mock); one in it reads their leaderboard.
  const isIn = Boolean(myEntries.entriesByContestId.get(contest.id)?.length) || bestPlace !== undefined;
  const entered = formatNumber(contest.entryCount ?? 0, locale);

  // A contest picked week by week still asks for the week taking picks now (#2641).
  const weekPicks = myEntries.state === 'ready' ? describeOpenSlotPicks(leagueCode, contest, myEntries.entriesByContestId.get(contest.id), myEntries.placeByEntryId) : null;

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
      eyebrow={(
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone="live">{displayString('page.leagues.homeHeroesLive')}</StatusBadge>
          {progress ? <Eyebrow data-testid={`${testId}-progress`} tone="inverse">{progress}</Eyebrow> : null}
        </div>
      )}
      isHighlighted={isHighlighted}
      testId={testId}
      title={contest.name}
      to={buildLeagueContestPath(leagueCode, contest.id)}
    >
      {bestPlace ? (
        <div className="flex flex-wrap items-baseline gap-2" data-testid={`${testId}-place`}>
          <Text size="xl" variant="numeral">{formatPlace(bestPlace)}</Text>
          <Text tone="onInverseMuted">
            {myBestRow?.total ? displayString('page.leagues.homeHeroesOfEnteredTotal', { entered, total: myBestRow.total }) : displayString('page.leagues.homeHeroesOfEntered', { entered })}
          </Text>
        </div>
      ) : null}
      {/* The standings sit on the deeper navy, so the shared states read on it as on a card. */}
      {heroStandings ? (
        <Tile as="div" className="relative" data-testid={`${testId}-standings`} padding="none" variant="inverseDeep">
          <QueryState
            empty={displayString('page.leagues.homeHeroesNoSubmittedEntries')}
            error={displayString('page.leagues.homeHeroesWeCouldnT')}
            isEmpty={(top) => !top.rows.length}
            loading={displayString('page.leagues.homeHeroesLoadingStandings')}
            query={{ data: standings ?? undefined, isError: heroStandings.isError, refetch: heroStandings.refetch }}
            rows={3}
          >
            {(top) => (
              <ol className="divide-y divide-inverse-border">
                {[...top.rows, ...top.myRowsBelow].map((row) => <HeroStandingRow key={row.entryId} row={row} testId={testId} />)}
              </ol>
            )}
          </QueryState>
        </Tile>
      ) : null}
    </HeroTile>
  );
}

function HeroStandingRow({ row, testId }: { row: StandingRow; testId: string }) {
  return (
    <li
      className={cn('flex items-center justify-between gap-3 px-3 py-1.5', row.isMine ? 'bg-on-inverse-hover' : undefined)}
      data-mine={row.isMine || undefined}
      data-testid={`${testId}-standing-${row.entryId}`}
    >
      <Text truncate weight={row.isMine ? 'semibold' : undefined}>
        {displayString(row.isMine ? 'page.leagues.homeHeroesStandingRowMine' : 'page.leagues.homeHeroesStandingRow', { position: row.position ?? '–', name: row.name })}
      </Text>
      <Text variant="value" tone="inherit" weight={row.isMine ? 'semibold' : undefined}>{row.total ?? '–'}</Text>
    </li>
  );
}

/**
 * A contest taking entries: "Open for entries" and its kind, its name, when entries close and a
 * countdown, then the viewer's next step in gold (Make your picks, or Edit picks and Add entry),
 * View contest, and a muted note: how many have entered, or which of the viewer's entries is in.
 */
function OpenHero({
  contest,
  hasTeam,
  isHighlighted,
  leagueCode,
  myEntries,
  now,
}: {
  contest: ContestDto;
  hasTeam: boolean;
  isHighlighted: boolean;
  leagueCode: string;
  myEntries: MyContestEntries;
  now: Date;
}) {
  const displayPreferences = useDisplayPreferences();
  const testId = `league-home-hero-${contest.id}`;
  const entries = myEntries.entriesByContestId.get(contest.id);
  const step = describeContestNextStep({
    bestPlace: undefined,
    contest,
    entriesState: myEntries.state,
    hasTeam,
    leagueCode,
    myEntries: entries,
    placeByEntryId: myEntries.placeByEntryId,
  });
  // The contest's lock, the one deadline every screen shows (#3079).
  const closesAt = contest.locksAt ?? null;
  const note = step.kind === 'note'
    ? step.note
    : step.kind === 'entered' && entries?.length
      ? entries.length === 1 && entries[0] ? displayString('page.leagues.homeHeroesEntryIn', { name: entries[0].name }) : displayString('page.leagues.homeHeroesEntriesIn', { n: formatNumber(entries.length, displayPreferences.locale) })
      : displayString('page.leagues.homeHeroesEntriesSoFar', { count: contest.entryCount ?? 0, n: formatNumber(contest.entryCount ?? 0, displayPreferences.locale) });

  return (
    <HeroTile
      actions={(
        <>
          {step.kind === 'start' ? (
            <StartEntryButton action={firstEntryAction(contest.membersPick)} contest={contest} label={contest.membersPick ? displayString('page.leagues.homeHeroesMakeYourPicks') : displayString('page.leagues.homeHeroesJoinTheDraw')} leagueCode={leagueCode} size="sm" testId={`${testId}-make-picks`} />
          ) : step.kind === 'entered' ? (
            <>
              <LinkButton data-action="edit-picks" data-testid={`${testId}-edit-picks`} size="sm" to={step.edit.to}>{step.edit.label}</LinkButton>
              {step.canAddEntry ? (
                <StartEntryButton action="add-entry" contest={contest} label={displayString('page.leagues.homeHeroesAddEntry')} leagueCode={leagueCode} size="sm" testId={`${testId}-add-entry`} variant="inverse" />
              ) : null}
            </>
          ) : null}
          {/* The contest page, in plain sight (#3438): who else is in, and the rules. */}
          <LinkButton data-testid={`${testId}-view`} size="sm" to={buildLeagueContestPath(leagueCode, contest.id)} variant="inverse">
            {displayString('page.leagues.homeHeroesViewContest')}
          </LinkButton>
          <Text data-testid={`${testId}-note`} tone="onInverseMuted">{note}</Text>
        </>
      )}
      edge="open"
      eyebrow={<Eyebrow tone="inverse">{displayString('page.leagues.homeHeroesOpenForEntries', { contestType: formatContestTypeName(contest.contestType) })}</Eyebrow>}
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
          <Countdown label={displayString('page.leagues.homeHeroesEntriesCloseIn')} now={now} testId={`${testId}-countdown`} tone="inverseAccent" until={closesAt} />
        </>
      ) : (
        <Text data-testid={`${testId}-closes`} tone="onInverseMuted">{displayString('word.opensOnceGameTimeSet')}</Text>
      )}
    </HeroTile>
  );
}
