/**
 * A Season competition decided with its champion, as the system decides one: its FINAL slot's one
 * Match decided by the result writer, the slot finished by a root admin, and the competition's
 * status and champion worked out from its slots (`SeasonCompetitionStatusService`). Test code only.
 */
import type { PrismaClient } from '@prisma/client';
import { SeasonSlotStatus } from '@poolmaster/shared/domain';
import { seasonSlotOfDefinition } from './event-edition';
import { createMatchRow } from './match-rows';
import { refreshSeasonCompetitionAndPhase } from './season-competition-statuses';
import { setSlotStatusByHand } from './slot-status-by-hand';
import { createEventOnSlots } from './slotted-events';

const FINAL_LENGTH_MS = 3 * 60 * 60 * 1000;

export interface CrownedCompetition {
  sportLeagueId: string;
  sportLeagueSeasonId: string;
  /** A FINAL slot definition of the competition to decide. */
  finalDefinitionId: string;
  startsAt: Date;
  eventName: string;
  /** The participants meeting in the final: the champion wins it. */
  champion: string;
  runnerUp: string;
  /** A root admin, who finishes the final's slot. */
  actorUserId: string;
}

/** Plays and decides the Season's final of the competition, so the competition completes with `champion` crowned. Answers the Season competition's id. */
export async function crownSeasonCompetition(prisma: PrismaClient, input: CrownedCompetition): Promise<string> {
  const { sportLeagueId, sportLeagueSeasonId, startsAt } = input;
  const seasonSlotId = await seasonSlotOfDefinition(prisma, { sportLeagueId, sportLeagueSeasonId }, input.finalDefinitionId, {
    isTestData: false, label: '', dates: { startsAt, endsAt: new Date(startsAt.getTime() + FINAL_LENGTH_MS) },
  });
  const event = await createEventOnSlots(prisma, { sportLeagueId, sportLeagueSeasonId, name: input.eventName, seasonSlotIds: [seasonSlotId], rounds: 1 });
  const round = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: event.id, roundNumber: 1 } } });
  const sides = [];
  for (const participantId of [input.champion, input.runnerUp]) {
    sides.push((await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId } })).id);
  }
  await createMatchRow(prisma, {
    sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1, isNeutralSite: true,
    teams: [sides[0] ?? null, sides[1] ?? null], scheduledDate: startsAt, result: { winnerSideNumber: 1, scores: [2, 1] },
  });
  await setSlotStatusByHand(prisma, [seasonSlotId], SeasonSlotStatus.COMPLETED, input.actorUserId);
  const { sportLeagueSeasonCompetitionId } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { sportLeagueSeasonCompetitionId: true } });
  await refreshSeasonCompetitionAndPhase(prisma, sportLeagueSeasonCompetitionId);
  return sportLeagueSeasonCompetitionId;
}
