import { calledVia } from '../support/in-memory-background-jobs';
import type { PrismaClient } from '@prisma/client';
import { GameSideStatus, MatchStatus, ParticipantStandingStatus } from '../../packages/shared/domain';
import { adaptersOver, seedUnit } from '../support/adapters-over';
import { recordingDerivations } from '../support/event-derivations';
import { createStrokePlayResultService } from '../../packages/core-api/src/modules/events/wiring';
import type { GolfRoundStatus } from '../../packages/core-api/src/modules/scoring-families/stroke-play/stroke-play-result-service';
import { integrationAdapters, integrationSyncFindings, viaRootAdminWriteRoute, viaScoreSyncUnit } from './helpers';
import { ADMIN_SOURCE } from '../support/fed-facts';

/** One golfer's score in a round, as the stroke-play writer stores it. */
export interface GolfRoundScore {
  sportEventParticipantId: string;
  strokes: number;
  scoreToPar: number;
  /** Holes thru; 18 once the golfer has finished. */
  thru?: number | null;
  /** The golfer's side status in the round: null while on the course. Finished by default. */
  status?: GameSideStatus | null;
}

/**
 * Writes golfers' rounds as the stroke-play writer does (#2008): each round's FIELD Game, created
 * with its first score, and each golfer's side result there. The event must have the rounds. A
 * Game is COMPLETED once every side written has a status, at `completedAt`.
 */
export async function writeGolfRounds(
  prisma: PrismaClient,
  sportEventId: string,
  rounds: ReadonlyArray<{ roundNumber: number; scores: readonly GolfRoundScore[]; completedAt?: Date | null }>,
): Promise<void> {
  await seedUnit(prisma, async () => adaptersOver(prisma).fieldGames.applyResults(sportEventId, { standingsBefore: await adaptersOver(prisma).fieldGames.findStandings(sportEventId),
    writtenAt: new Date(),
    games: rounds.map(({ roundNumber, scores, completedAt }) => {
      const sides = scores.map((score) => {
        const status = score.status === undefined ? GameSideStatus.FINISHED : score.status;
        return {
          sportEventParticipantId: score.sportEventParticipantId,
          score: score.strokes,
          scoreToPar: score.scoreToPar,
          periodsCompleted: score.thru === undefined ? (status === null ? null : 18) : score.thru,
          position: null,
          startPosition: null,
          status,
        };
      });
      const finished = sides.every((side) => side.status !== null);
      return {
        roundNumber,
        status: finished ? MatchStatus.COMPLETED : MatchStatus.IN_PROGRESS,
        completedAt: finished ? completedAt ?? null : null,
        sides,
      };
    }),
    standings: [],
  }));
}

/** One golfer's round as a root admin's upload enters it: the strokes, and how the round ended. */
export interface EnteredGolfRound {
  /** The golfer's `SportLeagueParticipant` id, as the upload names them. */
  participantId: string;
  strokes: number;
  scoreToPar: number;
  /** FINISHED by default; null is a golfer still on the course; DID_NOT_FINISH is a withdrawal. */
  status?: GolfRoundStatus;
  /** Holes thru, for a golfer still on the course. */
  thru?: number;
  /** The round the cut ended the golfer's event in. */
  missedCut?: boolean;
}

/**
 * Enters one round's scores as a root admin's score entry does
 * (`StrokePlayResultService.updateRoundScore`, one golfer at a time), which writes each golfer's
 * side result and their standing's total, score to par and status. A golf event's places are
 * stated, never worked out from a hand-entered round (#3870), so the helper then states each place
 * as a leaderboard would: lowest score to par first, a tie sharing its place, a golfer out of the
 * event unranked. The event keeps the status the test gives it: the entry's derivation is
 * recorded, not run. The event must have the round, and every golfer must be in its field.
 */
export async function enterGolfRound(sportEventId: string, roundNumber: number, rounds: readonly EnteredGolfRound[]): Promise<void> {
  const scores = calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), recordingDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit });
  const field = new Map((await integrationAdapters().sportEventParticipants.findBySportEvent(sportEventId)).map((row) => [row.participantId, row.id]));
  for (const round of rounds) {
    const sportEventParticipantId = field.get(round.participantId);
    if (sportEventParticipantId === undefined) throw new Error(`Golfer ${round.participantId} is not in the field of sport event ${sportEventId}.`);
    await scores.updateRoundScore(sportEventId, roundNumber, sportEventParticipantId, {
      strokes: round.strokes,
      scoreToPar: round.scoreToPar,
      status: round.status === undefined ? GameSideStatus.FINISHED : round.status,
      ...(round.thru === undefined ? {} : { thru: round.thru }),
      ...(round.missedCut === undefined ? {} : { missedCut: round.missedCut }),
    }, ADMIN_SOURCE);
  }
  const standings = await integrationAdapters().fieldGames.findStandings(sportEventId);
  const ranked = standings.filter((standing) => standing.scoreToPar !== null && RANKED_STATUSES.has(standing.status));
  for (const standing of standings) {
    const toPar = standing.scoreToPar;
    const place = toPar === null || !ranked.includes(standing) ? null : (() => {
      const position = ranked.filter((other) => (other.scoreToPar as number) < toPar).length + 1;
      const tied = ranked.filter((other) => other.scoreToPar === toPar).length > 1;
      return { position, displayPosition: `${tied ? 'T' : ''}${String(position)}` };
    })();
    if ((place?.position ?? null) !== standing.position || (place?.displayPosition ?? null) !== standing.displayPosition) {
      await scores.writePlace(sportEventId, standing.sportEventParticipantId, place, ADMIN_SOURCE, new Date());
    }
  }
}

/** The standings a leaderboard places: a golfer still in the event or done with it. */
const RANKED_STATUSES: ReadonlySet<ParticipantStandingStatus> = new Set([ParticipantStandingStatus.ACTIVE, ParticipantStandingStatus.IN_PROGRESS, ParticipantStandingStatus.COMPLETE]);
