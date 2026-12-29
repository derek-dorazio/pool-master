/**
 * Event-participant mapper (#236) — one field row's view (the row, its participant,
 * valuation, standing and its FIELD Game results) → the canonical SportEventParticipantDto.
 * A golf round is the row's scored side result in that round's FIELD Game (#2008), shown under
 * `rounds` with its golf block; a race result under `race`.
 */

import { isInField, latestParticipantRound, PARTICIPANT_SCORING_DEFINITIONS } from '@poolmaster/shared/domain';
import type { EventBracketTeamListResponse, EventFieldTeamListResponse, SportEventParticipantDto } from '@poolmaster/shared/dto/events.dto';
import type { BracketTeam, FieldTeam, ScoringFieldRow, SportEventParticipantView } from '@poolmaster/shared/db';
import { isRaceOfficial, raceResultOf } from '../modules/scoring-families/finish-position/score-runner';
import { scoredRoundsOf } from '../modules/scoring-families/stroke-play/scored-rounds';
import { mapSportLeagueParticipantToDto } from './participants.mapper';

/** The highest round a field row has a score in (#2047): read off its rounds, never stored; null before the first. */
export function currentRoundNumberOf(row: Pick<ScoringFieldRow, 'fieldResults'>): number | null {
  return latestParticipantRound(scoredRoundsOf(row), (round) => round)?.roundNumber ?? null;
}

export function mapSportEventParticipantToDto(view: SportEventParticipantView): SportEventParticipantDto {
  const { entry, valuation, standing } = view;
  const rounds = scoredRoundsOf(view);
  return {
    id: entry.id,
    sportEventId: entry.sportEventId,
    participantId: entry.participantId,
    status: entry.status,
    ranking: entry.ranking ?? null,
    oddsToWin: entry.oddsToWin ?? null,
    seedNumber: entry.seedNumber ?? null,
    participant: mapSportLeagueParticipantToDto(view.participant),
    valuation: valuation
      ? {
          id: valuation.id,
          sportEventTierId: valuation.sportEventSlotTierId,
          tierOrderIndex: valuation.tierOrderIndex,
          tierAssignedSource: valuation.tierAssignedSource,
          tierOverrideId: view.handValues.tierOverrideId,
          price: valuation.price,
          priceAssignedSource: valuation.priceAssignedSource,
          priceOverrideId: view.handValues.priceOverrideId,
        }
      : null,
    standing: standing
      ? {
          id: standing.id,
          position: standing.position,
          displayPosition: standing.displayPosition,
          status: standing.status,
          asOf: standing.asOf?.toISOString() ?? null,
          currentRound: currentRoundNumberOf(view),
          golf: standing.total !== null && standing.scoreToPar !== null
            ? {
                eventScoreToPar: standing.scoreToPar,
                eventStrokes: standing.total,
              }
            : null,
        }
      : null,
    rounds: roundBlocksOf(view),
    // One FIELD result list holds either a golfer's rounds or a runner's race: a row scored in rounds has no race.
    race: rounds.length > 0 ? null : raceBlockOf(view),
    affiliatedWithSportLeague: view.affiliatedWithSportLeague,
    inField: isInField(entry),
    createdAt: entry.createdAt.toISOString(),
    updatedAt: entry.updatedAt.toISOString(),
  };
}

/** Who is on an event's field, as a member's screen names its teams (#3985). */
export function mapFieldTeamsToResponse(teams: readonly FieldTeam[]): EventFieldTeamListResponse {
  return {
    teams: teams.map(({ id, participant }) => ({ id, participant: { id: participant.id, name: participant.name, shortName: participant.shortName ?? null } })),
  };
}

/** The teams of an event's matches, as the root admin's screens label them (#3985). */
export function mapBracketTeamsToResponse(teams: readonly BracketTeam[]): EventBracketTeamListResponse {
  return { teams: teams.map(({ id, name, seedNumber }) => ({ id, name, seedNumber: seedNumber ?? null })) };
}

/** The row's scored rounds, in round order, as the field and an opened leaderboard row show them. */
export function roundBlocksOf(row: Pick<ScoringFieldRow, 'fieldResults'>): SportEventParticipantDto['rounds'] {
  return scoredRoundsOf(row).map((round) => ({
    id: round.result.sportEventRoundMatchSideId,
    sportEventRoundId: round.sportEventRoundId,
    roundNumber: round.roundNumber,
    status: round.result.status,
    periodsCompleted: round.result.periodsCompleted,
    completedAt: round.result.status === null ? null : round.gameCompletedAt?.toISOString() ?? null,
    // A scored round is golf's: its text is golf's to-par scoring's (#2122), so a client shows it as given.
    golf: {
      strokes: round.result.score,
      scoreToPar: round.result.scoreToPar,
      scoreText: PARTICIPANT_SCORING_DEFINITIONS.STROKES_TO_PAR_TOTAL.formatRound({ status: round.result.status, strokes: round.result.score, scoreToPar: round.result.scoreToPar }),
    },
  }));
}

/** The runner's race result (#2008): its side result in the race's one FIELD Game, and its rider. */
export function raceBlockOf(view: Pick<ScoringFieldRow, 'fieldResults'>): SportEventParticipantDto['race'] {
  const raced = raceResultOf(view);
  if (!raced || raced.result.status === null) return null;
  return {
    finishPosition: raced.result.position,
    startPosition: raced.result.startPosition,
    resultStatus: raced.result.status,
    isOfficial: isRaceOfficial(raced),
  };
}
