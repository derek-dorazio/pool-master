/**
 * One entry's opened leaderboard row (#4096) → `ContestEntryStandingDetailDto`. The live board's
 * slice and a settled slot's saved rows are both shaped here, by the same functions, so an entry
 * reads the same before and after its slot settles.
 */
import { holderOf } from '../modules/scoring-families/head-to-head/pick-holder';
import { toPickHolderDto } from './game-picks.mapper';
import { ScoringFamily, type LeaderboardKind, type MatchStatus, type PickOutcome, type SportEventParticipantStatus, type ParticipantStandingStatus, type CheckTimes } from '@poolmaster/shared/domain';
import type { ContestEntryWithSquad, PickedFieldRow, SportEventParticipantView } from '@poolmaster/shared/db';
import type {
  ContestEntryBracketGameDto,
  ContestEntryStandingDetailDto,
  ContestEntryStandingPickDto,
  ContestEntryStandingPicksDto,
  PickEmBoardGameDto,
  SportEventParticipantDto,
} from '@poolmaster/shared/dto';
import { toCheckTimes } from './contest-board.mapper';
import type { BracketSheetGame } from '../modules/contests/bracket-sheet';
import type { LineupPickScore } from '../modules/contests/board-detail';
import type { SurvivorLeaderboardEntryWeekRow } from './survivor-leaderboard.mapper';
import type { PickEmBoardGameRow } from './pick-em-leaderboard.mapper';
import { mapRoundSlotToDto } from './sport-event-matches.mapper';
import { currentRoundNumberOf, raceBlockOf, roundBlocksOf } from './sport-event-participants.mapper';

/** The entry's place and total in the contest, off its board or its saved standing, with its type's own facts. */
export type EntryStandingRow = Pick<ContestEntryStandingDetailDto, 'position' | 'tied' | 'displayPosition' | 'podiumPlace' | 'totalText' | 'standing'>;

/** The entry in the slot shown. */
export type EntrySlotDetail = Pick<ContestEntryStandingDetailDto, 'slotResult' | 'picks'>;

export function toContestEntryStandingDetail(entry: Pick<ContestEntryWithSquad, 'id' | 'name' | 'squadId' | 'squadName'>, contestSeasonSlotId: string, row: EntryStandingRow, shown: EntrySlotDetail & Pick<ContestEntryStandingDetailDto, 'slotMissed'>, times: CheckTimes): ContestEntryStandingDetailDto {
  return {
    id: entry.id,
    name: entry.name,
    squad: { id: entry.squadId, name: entry.squadName },
    ...row,
    contestSeasonSlotId,
    ...shown,
    ...toCheckTimes(times),
  };
}

/** What an opened row shows of a picked participant beside its score: who it is, and its own result lines. */
export interface PickedParticipant {
  participantId: string;
  name: string;
  fieldStatus: SportEventParticipantStatus;
  standingStatus: ParticipantStandingStatus | null;
  eventDisplayPosition: string | null;
  rounds: SportEventParticipantDto['rounds'];
  /** The highest round it has a score in; null before the first. */
  currentRoundNumber: number | null;
  race: SportEventParticipantDto['race'];
}

/** A picked participant off the live board's field. */
export function pickedParticipantOfField(row: SportEventParticipantView): PickedParticipant {
  const rounds = roundBlocksOf(row);
  return {
    participantId: row.entry.participantId,
    name: row.participant.name,
    fieldStatus: row.entry.status,
    standingStatus: row.standing?.status ?? null,
    eventDisplayPosition: row.standing?.displayPosition ?? null,
    rounds,
    currentRoundNumber: row.standing === null ? null : currentRoundNumberOf(row),
    // One FIELD result list holds either a golfer's rounds or a runner's race.
    race: rounds.length > 0 ? null : raceBlockOf(row),
  };
}

/** A picked participant off its own row, read by id once the slot has settled. */
export function pickedParticipantOfRow(row: PickedFieldRow): PickedParticipant {
  return {
    participantId: row.participant.id,
    name: row.participant.name,
    fieldStatus: row.entry.status,
    standingStatus: row.standing?.status ?? null,
    eventDisplayPosition: row.standing?.displayPosition ?? null,
    rounds: roundBlocksOf(row),
    currentRoundNumber: currentRoundNumberOf(row),
    race: raceBlockOf(row),
  };
}

type Opponent = { name: string; shortName: string | null };
/** The team a field row stands for, by the row's id; null for a side not decided yet. */
export type OpponentOf = (sportEventParticipantId: string | null) => Opponent | null;

type PickDetail = Pick<ContestEntryStandingPickDto, 'golf' | 'race' | 'knockout' | 'composite'>;
const NO_DETAIL: PickDetail = { golf: null, race: null, knockout: null, composite: null };

/** How a pick's score came about, in the one block its scoring family (or a composite total) has (#606). */
function pickDetailOf(detail: LineupPickScore['detail'], participant: PickedParticipant, opponentOf: OpponentOf): PickDetail {
  if ('scoringDefinition' in detail) return { ...NO_DETAIL, composite: { gameCount: detail.gameCount, stats: detail.stats } };
  switch (detail.scoringFamily) {
    case ScoringFamily.STROKE_PLAY:
      return { ...NO_DETAIL, golf: {
        unplayedRoundNumbers: detail.unplayedRoundNumbers,
        rounds: participant.rounds.flatMap(({ roundNumber, status, periodsCompleted, golf: round }) => (round === null ? [] : [{ roundNumber, status, periodsCompleted, scoreText: round.scoreText }])),
        currentRoundNumber: participant.currentRoundNumber,
      } };
    case ScoringFamily.FINISH_POSITION:
      return { ...NO_DETAIL, race: {
        finishPosition: participant.race?.finishPosition ?? null,
        resultStatus: participant.race?.resultStatus ?? null,
        isOfficial: participant.race?.isOfficial ?? false,
      } };
    case ScoringFamily.HEAD_TO_HEAD: {
      const { wins, upsetBonusPoints, standing, outInRoundNumber, games, nextGame } = detail;
      return { ...NO_DETAIL, knockout: {
        wins,
        upsetBonusPoints,
        standing,
        outInRoundNumber,
        games: games.map(({ roundNumber, opponentId, outcome }) => ({ roundNumber, opponent: opponentOf(opponentId), outcome })),
        nextGame: nextGame === null ? null : {
          roundNumber: nextGame.roundNumber,
          opponent: opponentOf(nextGame.opponentId),
          startsAt: nextGame.scheduledDate?.toISOString() ?? null,
          inProgress: nextGame.inProgress,
        },
      } };
    }
  }
}

/** One pick of a lineup: its score (the board's own), with its participant's name and result lines. */
export function toEntryStandingPick(
  { pickId, sportEventParticipantId, isDropped, totalText, detail }: LineupPickScore,
  participant: PickedParticipant,
  value: Pick<ContestEntryStandingPickDto, 'tierNumber' | 'price'>,
  opponentOf: OpponentOf,
): ContestEntryStandingPickDto {
  return {
    pickId,
    sportEventParticipantId,
    participantId: participant.participantId,
    participantName: participant.name,
    isDropped,
    totalText,
    ...value,
    eventDisplayPosition: participant.eventDisplayPosition,
    fieldStatus: participant.fieldStatus,
    standingStatus: participant.standingStatus,
    ...pickDetailOf(detail, participant, opponentOf),
  };
}

type PicksOf<Kind extends LeaderboardKind> = Extract<ContestEntryStandingPicksDto, { kind: Kind }>;
export type RosterPicks = PicksOf<typeof LeaderboardKind.ROSTER>;
export type PickEmPicks = PicksOf<typeof LeaderboardKind.PICK_EM>;
export type SurvivorPicks = PicksOf<typeof LeaderboardKind.SURVIVOR>;

/** What a lineup's opened row shows beside its picks. */
export type LineupTotals = Pick<RosterPicks, 'lineupValue' | 'spend' | 'roundNumbers'>;

/** The rounds the picks have a score in, and those they are scored for without playing, in round order. */
export function shownRoundNumbers(picks: readonly Pick<ContestEntryStandingPickDto, 'golf'>[]): number[] {
  const roundNumbers = picks.flatMap(({ golf }) => (golf === null ? [] : [...golf.rounds.map((round) => round.roundNumber), ...golf.unplayedRoundNumbers]));
  return [...new Set(roundNumbers)].sort((left, right) => left - right);
}

/** A pick'em game as its board shows it. */
function toPickEmBoardGame(game: PickEmBoardGameRow): PickEmBoardGameDto {
  return {
    ...game,
    kickoff: game.kickoff.toISOString(),
    sides: game.sides.map((side) => ({ ...side, team: side.team === null ? null : { ...side.team } })),
  };
}

/** One pick'em pick with its game. */
export function toPickEmStandingPick(pick: { sportEventParticipantId: string; confidence: number | null; outcome: PickOutcome; points: number | null }, game: PickEmBoardGameRow): PickEmPicks['picks'][number] {
  return { game: toPickEmBoardGame(game), sportEventParticipantId: pick.sportEventParticipantId, confidence: pick.confidence, outcome: pick.outcome, points: pick.points };
}

/** A survivor pick of a week that has not settled, as its board holds it: no team until its game has kicked off. */
export function toLiveSurvivorPick({ team, teamShortName, game }: Pick<SurvivorLeaderboardEntryWeekRow, 'team' | 'teamShortName' | 'game'>): SurvivorPicks['pick'] {
  if (team === null) return null;
  return { team, teamShortName, game: game === null ? null : { ...game, scheduledDate: game.scheduledDate?.toISOString() ?? null } };
}

/** A survivor pick of a week whose scores are not shown: the picked team's side of its game, and the other. */
export function toSurvivorStandingPick(game: PickEmBoardGameRow, scheduledDate: Date | null, sportEventParticipantId: string): SurvivorPicks['pick'] {
  const picked = game.sides.find((side) => side.team?.sportEventParticipantId === sportEventParticipantId);
  if (picked?.team == null) return null;
  const opponent = game.sides.find((side) => side.sideNumber !== picked.sideNumber)?.team ?? null;
  const status: MatchStatus = game.status;
  return {
    team: picked.team.name,
    teamShortName: picked.team.shortName,
    game: opponent === null ? null : {
      opponent: opponent.name,
      opponentShortName: opponent.shortName,
      sideNumber: picked.sideNumber,
      homeAway: picked.homeAway,
      scheduledDate: scheduledDate?.toISOString() ?? null,
      status,
      outcome: picked.outcome,
      teamScore: null,
      opponentScore: null,
    },
  };
}

/** One game of an entry's bracket. */
export function toEntryBracketGame({ match, isFinal, sides, pick, pickedSideNumber }: BracketSheetGame): ContestEntryBracketGameDto {
  const teamDto = (team: BracketSheetGame['sides'][number]['team']) => (team === null ? null : { sportEventParticipantId: team.id, name: team.name, seedNumber: team.seedNumber ?? null });
  return {
    sportEventRoundMatchId: match.id,
    roundNumber: match.roundNumber,
    matchNumber: match.matchNumber,
    slot: mapRoundSlotToDto(match.slot),
    isFinal,
    seedGroupId: match.seedGroupId,
    seedGroupName: match.seedGroupName,
    status: match.status,
    sides: sides.map(({ sideNumber, outcome, team, predictedTeam, predictedFedSeat, pickHolder, reachedByPickOutcome }) => ({
      sideNumber, outcome, team: teamDto(team), predictedTeam: teamDto(predictedTeam), predictedFedSeat, pickHolder: pickHolder === null ? null : toPickHolderDto(pickHolder), reachedByPickOutcome,
    })),
    pick: pick === null ? null : { holder: toPickHolderDto(holderOf(pick)), sideNumber: pickedSideNumber, outcome: pick.outcome, points: pick.points },
  };
}
