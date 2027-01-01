import { displayString } from '@poolmaster/contract/display-strings';
import { LeaderboardKind, PickOutcome, SurvivorWeekOutcome } from '@poolmaster/contract';
import type { ContestDetailDto, ContestEntryStandingDetailDto } from '@/lib/api';
import { Text, formatDateTimeDisplay, formatScoredPoints, useDisplayPreferences } from '@/features/shared/ui';
import { contestRosterParticipantNoun, contestScoreUnit } from '../contest-sport';
import { EventScheduleChip } from '../event-schedule-chip';
import { teamLabel, teamNamesByFieldRow, teamsOnGames } from '@/lib/game-names';
import { pickEmBoardGames, pickLabel, reportMissingTeam, teamNameIn } from '../pick-em-board';
import { PickCell } from '../pick-em-pick-cell';
import { survivorGameLine, survivorResultLine } from '../survivor-board';
import { BracketView } from './bracket-view';
import { LineupTable } from './lineup-table';

type StandingPicks = ContestEntryStandingDetailDto['picks'];
type PicksOf<Kind extends LeaderboardKind> = Extract<StandingPicks, { kind: Kind }>;

/** An entry's picks in the slot shown and how they are doing, as `getContestEntryStanding` answers them. */
export interface EntryStandingBodyProps {
  contest: Pick<ContestDetailDto, 'coveredSlots' | 'picksPlayers' | 'sport'>;
  entry: Pick<ContestEntryStandingDetailDto, 'id' | 'contestSeasonSlotId' | 'picks' | 'standing'>;
  /** Whether the entry is the viewer's own team's: its bracket marks the picks as theirs. */
  isMine: boolean;
}

function NoPicks({ children }: { children: string }) {
  return <div className="px-4 py-3"><Text as="p" data-testid="entry-standing-no-picks" variant="meta">{children}</Text></div>;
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
  const teamName = teamNameIn(teamNamesByFieldRow(teamsOnGames(weekGames), teamLabel), reportMissingTeam(slotId));
  const picks = new Map(week.picks.map((pick) => [pick.game.sportEventRoundMatchId, pick]));
  return (
    <>
      <div className="divide-y divide-border" data-testid="entry-standing-pick-em">
        <div className="grid gap-3 px-4 py-2" style={{ gridTemplateColumns: PICK_EM_COLUMNS }}>
          <Text variant="label">{displayString('page.contests.picksGame')}</Text>
          <Text variant="label">{displayString('page.contests.standingPick')}</Text>
          <Text align="right" variant="label">{displayString('page.contests.boardPts')}</Text>
        </div>
        {pickEmBoardGames(weekGames, (startsAt) => formatDateTimeDisplay(startsAt, displayPreferences)).map((game) => {
          const pick = picks.get(game.id);
          if (!pick) return null;
          const testId = `entry-standing-game-${game.id}`;
          return (
            <div className="grid items-baseline gap-3 px-4 py-2" data-testid={testId} key={game.id} style={{ gridTemplateColumns: PICK_EM_COLUMNS }}>
              <div className="min-w-0">
                <Text as="div" weight="semibold">{game.matchup}</Text>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <Text tone="muted" truncate variant="caption">{game.progress}</Text>
                  <EventScheduleChip status={game.status} testId={`${testId}-schedule`} />
                </div>
              </div>
              <div className="min-w-0">
                <PickCell label={pickLabel(pick.sportEventParticipantId, teamName)} pick={pick} testId={`${testId}-pick-${entryId}`} />
                {pick.confidence === null ? null : (
                  <Text as="div" data-testid={`${testId}-confidence`} variant="caption">{displayString('page.contests.gamesConfidenceValue', { n: pick.confidence })}</Text>
                )}
              </div>
              <Text align="right" data-testid={`${testId}-points`}>{formatScoredPoints(pick.points)}</Text>
            </div>
          );
        })}
      </div>
      {week.tiebreakerValue === null ? null : (
        <div className="px-4 py-2">
          <Text as="p" data-testid="entry-standing-tiebreaker" size="xs" variant="meta">{displayString('page.contests.rosterTiebreaker', { value: week.tiebreakerValue })}</Text>
        </div>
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
  const result = survivorResultLine(shown, (startsAt) => formatDateTimeDisplay(startsAt, displayPreferences));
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
  const { contestSeasonSlotId, id, picks, standing } = entry;
  const { sport } = contest;
  switch (picks.kind) {
    case LeaderboardKind.ROSTER: {
      if (picks.picks.length + picks.picksOutsideField.length === 0) {
        return <NoPicks>{displayString('page.contests.boardNoScoredPicks')}</NoPicks>;
      }
      const eventId = contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === contestSeasonSlotId)?.sportEventId ?? '';
      return <LineupTable entryId={id} eventId={eventId} lineup={picks} participant={contestRosterParticipantNoun(contest).one} sport={sport} />;
    }
    case LeaderboardKind.PICK_EM:
      return <PickEmBody entryId={id} slotId={contestSeasonSlotId} week={picks} />;
    case LeaderboardKind.SURVIVOR:
      return <SurvivorBody isMine={isMine} week={picks} />;
    case LeaderboardKind.BRACKET: {
      const champion = standing.kind === LeaderboardKind.BRACKET ? standing.champion : null;
      return (
        <div className="p-4">
          <BracketView
            champion={champion && { team: champion, fedSeat: null, isOut: champion.outcome === PickOutcome.BUSTED }}
            currentRoundNumber={picks.currentRoundNumber}
            games={picks.games}
            isOwnEntry={isMine}
            tiebreaker={{ value: picks.tiebreakerValue, unit: contestScoreUnit(sport) }}
          />
        </div>
      );
    }
  }
}
