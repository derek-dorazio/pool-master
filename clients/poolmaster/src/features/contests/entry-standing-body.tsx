import { displayString } from '@poolmaster/contract/display-strings';
import { formatDollars, LeaderboardKind, SurvivorWeekOutcome, type Sport } from '@poolmaster/contract';
import type { ContestDto, ContestEntryStandingDetailDto } from '@/lib/api';
import { Text, formatDateTimeDisplay, useDisplayPreferences } from '@/features/shared/ui';
import { describeBracketTiebreaker, formatPoints } from './bracket-layout';
import { BracketView } from './bracket-view';
import { drawBracket } from './bracket-view-model';
import { contestRosterParticipantNoun, contestScoreUnit } from './contest-sport';
import { EventScheduleChip } from './event-schedule-chip';
import { LineupColumnHeads, LineupColumns, LineupPickRow } from './lineup-table';
import { pickEmBoardGames, pickLabel, reportMissingTeam, teamNameIn, teamNamesOfGames } from './pick-em-board';
import { PickCell } from './pick-em-pick-cell';
import { buildEntryLineupView, type EntryLineup } from './scoring-family-ui/entry-lineup';
import { survivorGameLine, survivorResultLine } from './survivor-board';
import { useEventRoundNames } from './use-bracket-round-label';

type StandingPicks = ContestEntryStandingDetailDto['picks'];
type PicksOf<Kind extends LeaderboardKind> = Extract<StandingPicks, { kind: Kind }>;

/** An entry's picks in the slot shown and how they are doing, as `getContestEntryStanding` answers them. */
export interface EntryStandingBodyProps {
  contest: Pick<ContestDto, 'coveredSlots' | 'picksPlayers' | 'sport'>;
  entry: Pick<ContestEntryStandingDetailDto, 'id' | 'contestSeasonSlotId' | 'picks'>;
  /** Whether the entry is the viewer's own team's: its bracket marks the picks as theirs. */
  isMine: boolean;
}

function NoPicks({ children }: { children: string }) {
  return <Text as="p" className="px-4 py-3" data-testid="entry-standing-no-picks" tone="muted" variant="meta">{children}</Text>;
}

/** A muted line under the picks. */
function PicksNote({ children, testId }: { children: string; testId: string }) {
  return <Text as="p" className="px-4 py-2" data-testid={testId} size="xs" tone="muted" variant="meta">{children}</Text>;
}

/** A lineup: each pick with its place, score and the columns its event is scored by. */
function LineupBody({ entryId, eventId, lineup, participant, sport }: { entryId: string; eventId: string; lineup: EntryLineup; participant: string; sport: Sport }) {
  const displayPreferences = useDisplayPreferences();
  // A team's games are told by round: only a lineup of teams names one, so no other reads them.
  const rounds = useEventRoundNames(lineup.picks.some((pick) => pick.knockout !== null) ? eventId : '');
  const view = buildEntryLineupView(entryId, lineup, sport, {
    roundName: rounds.nameOfRound,
    formatStart: (startsAt) => formatDateTimeDisplay(startsAt, displayPreferences),
  });
  if (view.rows.length === 0) {
    return <NoPicks>{displayString('page.contests.boardNoScoredPicks')}</NoPicks>;
  }
  // The rounds are named before a team's games show, so none reads "Round N" first (#2200).
  if (rounds.isLoading) {
    return null;
  }
  const { spend } = lineup;
  return (
    <>
      <LineupColumns testId="entry-standing-lineup">
        <LineupColumnHeads columns={view.columns} participant={participant} />
        <div className="divide-y divide-border">
          {view.rows.map((pick) => <LineupPickRow columns={view.columns} entryId={entryId} key={pick.pickId} pick={pick} showStats />)}
        </div>
      </LineupColumns>
      {spend === null ? null : (
        <PicksNote testId="entry-standing-spend">
          {spend.salaryCap === null
            ? displayString('page.contests.budgetSpent', { spent: formatDollars(spend.spent) })
            : displayString('page.contests.budgetSpentOfCap', { spent: formatDollars(spend.spent), cap: formatDollars(spend.salaryCap) })}
        </PicksNote>
      )}
      {view.footnote ? <PicksNote testId={view.footnote.testId}>{view.footnote.text}</PicksNote> : null}
      {view.rows.some((pick) => pick.isDropped) ? (
        <PicksNote testId="contest-leaderboard-dropped-note">{displayString('page.contests.leaderboardDroppedNote')}</PicksNote>
      ) : null}
    </>
  );
}

/** The game, the pick (in a confidence pool with its value under it), then what it earned. */
const PICK_EM_COLUMNS = 'minmax(0,3fr) minmax(0,2fr) 2.5rem';

/** A pick'em week: each game the viewer may see the pick of, with the pick marked right or missed. */
function PickEmBody({ entryId, slotId, week }: { entryId: string; slotId: string; week: PicksOf<typeof LeaderboardKind.PICK_EM> }) {
  const displayPreferences = useDisplayPreferences();
  if (week.picks.length === 0) {
    return <NoPicks>{displayString('page.contests.standingNoPicksShown')}</NoPicks>;
  }
  const weekGames = week.picks.map((pick) => pick.game);
  const teamName = teamNameIn(teamNamesOfGames(weekGames), reportMissingTeam(slotId));
  const picks = new Map(week.picks.map((pick) => [pick.game.sportEventRoundMatchId, pick]));
  return (
    <>
      <div className="divide-y divide-border" data-testid="entry-standing-pick-em">
        <div className="grid gap-3 px-4 py-2" style={{ gridTemplateColumns: PICK_EM_COLUMNS }}>
          <Text variant="label">{displayString('page.contests.picksGame')}</Text>
          <Text variant="label">{displayString('page.contests.standingPick')}</Text>
          <Text className="text-right" variant="label">{displayString('page.contests.boardPts')}</Text>
        </div>
        {pickEmBoardGames(weekGames, (startsAt) => formatDateTimeDisplay(startsAt, displayPreferences)).map((game) => {
          const pick = picks.get(game.id);
          if (!pick) return null;
          const testId = `entry-standing-game-${game.id}`;
          return (
            <Text as="div" className="grid items-baseline gap-3 px-4 py-2" data-testid={testId} key={game.id} style={{ gridTemplateColumns: PICK_EM_COLUMNS }}>
              <span className="block min-w-0">
                <Text as="span" className="block" size="inherit" weight="semibold">{game.matchup}</Text>
                <span className="flex min-w-0 flex-wrap items-center gap-2">
                  <Text as="span" className="truncate" tone="muted" variant="caption">{game.progress}</Text>
                  <EventScheduleChip status={game.status} testId={`${testId}-schedule`} />
                </span>
              </span>
              <span className="min-w-0">
                <PickCell label={pickLabel(pick.sportEventParticipantId, teamName)} pick={pick} testId={`${testId}-pick-${entryId}`} wraps />
                {pick.confidence === null ? null : (
                  <Text as="span" className="block" data-testid={`${testId}-confidence`} variant="caption">{displayString('page.contests.gamesConfidenceValue', { n: pick.confidence })}</Text>
                )}
              </span>
              <Text className="text-right" data-testid={`${testId}-points`} size="inherit">{pick.points === null ? '—' : formatPoints(pick.points)}</Text>
            </Text>
          );
        })}
      </div>
      {week.tiebreakerValue === null ? null : (
        <PicksNote testId="entry-standing-tiebreaker">{displayString('page.contests.rosterTiebreaker', { value: week.tiebreakerValue })}</PicksNote>
      )}
    </>
  );
}

/** A survivor week: the one team picked and how its game went. */
function SurvivorBody({ isMine, week }: { isMine: boolean; week: PicksOf<typeof LeaderboardKind.SURVIVOR> }) {
  const displayPreferences = useDisplayPreferences();
  const { outcome, pick } = week;
  const isLost = outcome === SurvivorWeekOutcome.LIFE_LOST || outcome === SurvivorWeekOutcome.ELIMINATED;
  // Another team's pick waits for its game's kickoff; a week with none of the viewer's own has none.
  if (pick === null && !isLost && (isMine || outcome === null)) {
    return <NoPicks>{displayString('page.contests.survNoPick')}</NoPicks>;
  }
  const shown = { outcome, team: pick?.team ?? null, teamShortName: pick?.teamShortName ?? null, game: pick?.game ?? null };
  const game = survivorGameLine(shown);
  const result = survivorResultLine(shown, null, (startsAt) => formatDateTimeDisplay(startsAt, displayPreferences));
  return (
    <div className="px-4 py-3" data-testid="entry-standing-survivor">
      <Text as="p" size="sm" weight="semibold">{game}</Text>
      {result && result !== game ? <Text as="p" data-testid="entry-standing-survivor-result" tone={isLost ? 'danger' : 'muted'} variant="caption">{result}</Text> : null}
    </div>
  );
}

/**
 * How an entry's picks in one slot are doing (#4105), by its contest type: the same body wherever
 * an entry is opened, on its own page or under its leaderboard row. It reads the entry alone and
 * nothing of a leaderboard.
 */
export function EntryStandingBody({ contest, entry, isMine }: EntryStandingBodyProps) {
  const { contestSeasonSlotId, id, picks } = entry;
  const sport = contest.sport ?? null;
  switch (picks.kind) {
    case LeaderboardKind.ROSTER: {
      const eventId = contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === contestSeasonSlotId)?.sportEventId ?? '';
      return sport === null ? null : <LineupBody entryId={id} eventId={eventId} lineup={picks} participant={contestRosterParticipantNoun(contest).one} sport={sport} />;
    }
    case LeaderboardKind.PICK_EM:
      return <PickEmBody entryId={id} slotId={contestSeasonSlotId} week={picks} />;
    case LeaderboardKind.SURVIVOR:
      return <SurvivorBody isMine={isMine} week={picks} />;
    case LeaderboardKind.BRACKET:
      return (
        <div className="p-4">
          <BracketView
            drawing={drawBracket(picks.games)}
            isOwnEntry={isMine}
            picking={null}
            tiebreaker={describeBracketTiebreaker(picks.tiebreakerValue, contestScoreUnit(sport))}
          />
        </div>
      );
  }
}
