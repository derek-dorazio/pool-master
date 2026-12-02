import { BALLDONTLIE_TEST_PROVIDER_ID } from '../support/balldontlie-provider-rows';
import { randomUUID } from 'node:crypto';
import { PlayInOutcome, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { PrismaSportEventRepository, PrismaSportEventRoundRepository } from '../../packages/core-api/src/adapters';
import { createSportEventRow } from '../support/sport-event-rows';
import { getAppPrisma, getPrisma } from './helpers';
import { sportLeagueRowDefaults } from '../support/league-profiles';
import { SYNCED_PROVIDER_ID, syncLeagueTo } from '../support/league-sync';
import { sportRowKeys } from '../support/sport-rows';
import { eventRoundSlots, fixtureSeasonId } from '../support/event-edition';
import { sportPlay } from '../support/sport-play';

// A synced draft playoff with a play-in round (10h.2f.2), for the play-in link and seat-pick
// integration tests: written row by row, as a root admin's seats and the field would leave it.

export const KICKOFF = new Date('2026-11-15T18:00:00.000Z');
const { WINNER } = PlayInOutcome;

/** A link as the route takes it: to a seat, or to a side of another play-in match. */
export const toSeat = (matchNumber: number, seatId: string, outcome: PlayInOutcome = WINNER) => ({ matchNumber, outcome, toSeatId: seatId, toMatchNumber: null, toSideNumber: null });
export const toSide = (matchNumber: number, toMatchNumber: number, toSideNumber: number, outcome: PlayInOutcome = WINNER) => ({ matchNumber, outcome, toSeatId: null, toMatchNumber, toSideNumber });

/**
 * A synced draft playoff of a play-in round, two semifinals and a final. The semifinal seats one
 * league-wide group, 1 v 4 and 2 v 3, the better seed on side 1; the 1 and 2 are seated, and the 3
 * and 4 are left for the play-in. The play-in slot has two matches of two seats each with no seed
 * line (as the NCAA's First Four), all four seated. Every seated team is on the field.
 */
export async function playInPlayoff() {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
  const sportLeague = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Play-in ${randomUUID()}` },
  });
  await syncLeagueTo(prisma, sportLeague.id, 'nfl');
  const externalId = `play-in-${randomUUID().slice(0, 6)}`;
  const sportLeagueSeasonId = await fixtureSeasonId(prisma, sportLeague.id, 2026);
  const conference = await prisma.sportLeagueConference.create({ data: { sportLeagueId: sportLeague.id, code: 'ALL', name: 'All teams', description: 'Every team of the test league.', displayOrder: 1 } });
  const event = await createSportEventRow(new PrismaSportEventRepository(getAppPrisma()), {
    sportLeagueId: sportLeague.id,
    sportLeagueSeasonId,
    providerRef: { providerId: SYNCED_PROVIDER_ID, externalId },
    name: 'Play-in Playoffs',
    startDate: KICKOFF,
    status: SportEventStatus.DRAFT,
    autoLifecycleEnabled: true,
  });
  const eventSlotIds = await eventRoundSlots(prisma, event.id, [{ slotKind: 'PLAY_IN' }, { slotKind: 'SEMIFINAL' }, { slotKind: 'FINAL', isNeutralSite: true }], { isTestData: false });
  const eventSlots = await prisma.sportEventSlot.findMany({
    where: { id: { in: eventSlotIds } },
    select: { id: true, seasonSlot: { select: { id: true, sportLeagueCompetitionSlotId: true, sportLeagueSeasonCompetitionId: true, isTestData: true, definition: { select: { slotKind: true, sportLeagueCompetitionId: true } } } } },
  });
  const seasonSlotOf = new Map(eventSlots.map((eventSlot) => [eventSlot.id, eventSlot.seasonSlot]));
  await new PrismaSportEventRoundRepository(getAppPrisma()).createMany(eventSlotIds.map((eventSlotId, index) => ({
    sportEventId: event.id, seasonSlotId: seasonSlotOf.get(eventSlotId)?.id ?? '', roundNumber: index + 1, scheduledDate: KICKOFF,
  })));
  const slotOf = (kind: string) => {
    const slot = eventSlots.map((eventSlot) => eventSlot.seasonSlot).find((each) => each.definition.slotKind === kind);
    if (slot === undefined) throw new Error(`fixture: no ${kind} slot`);
    return slot;
  };
  const playIn = slotOf('PLAY_IN');
  const semifinal = slotOf('SEMIFINAL');
  const competitionId = semifinal.definition.sportLeagueCompetitionId;
  const group = await prisma.sportLeagueCompetitionSeedGroup.create({
    data: { sportLeagueId: sportLeague.id, sportLeagueCompetitionId: competitionId, code: 'LEAGUE', name: 'Play-in League', description: 'The whole league, seeded as one.', orderIndex: 1, namedPerSeason: false },
  });
  /** One team of the Season, on the field. */
  const team = async (name: string) => {
    const participant = await prisma.participant.create({ data: { sportLeagueId: sportLeague.id, name: `${name} ${randomUUID().slice(0, 6)}`, participantType: 'TEAM' } });
    await prisma.participantProviderMapping.create({ data: { participantId: participant.id, sportLeagueId: sportLeague.id, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId: `${externalId}-${name}` } });
    const seasonTeam = await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: sportLeague.id, sportLeagueSeasonId, participantId: participant.id, conferenceId: conference.id } });
    const row = await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id } });
    return { participantId: participant.id, seasonTeamId: seasonTeam.id, rowId: row.id };
  };
  /** A definition seat and its Season copy, holding `seasonTeamId` if given. */
  const seat = async (slot: typeof playIn, place: { seed: number | null; matchNumber: number; sideNumber: number }, seasonTeamId: string | null) => {
    const seedGroupId = place.seed === null ? null : group.id;
    const definition = await prisma.sportLeagueCompetitionSlotBracketSeat.create({
      data: { sportLeagueCompetitionId: competitionId, sportLeagueCompetitionSlotId: slot.sportLeagueCompetitionSlotId, seedGroupId, seed: place.seed, matchNumber: place.matchNumber, startingSideNumber: place.sideNumber },
    });
    const { id } = await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.create({
      data: {
        sportLeagueId: sportLeague.id, sportLeagueCompetitionId: competitionId, sportLeagueCompetitionSlotId: slot.sportLeagueCompetitionSlotId, sportLeagueSeasonCompetitionSlotId: slot.id, sportLeagueSeasonId,
        sportLeagueSeasonCompetitionId: slot.sportLeagueSeasonCompetitionId, isTestData: slot.isTestData, definitionSeatId: definition.id,
        seedGroupId, seed: place.seed, matchNumber: place.matchNumber, startingSideNumber: place.sideNumber, seasonTeamId, ...(seasonTeamId !== null && { teamSetAt: KICKOFF }),
      },
    });
    return id;
  };
  const seedTeams = { 1: await team('Seed 1'), 2: await team('Seed 2') };
  const seedSeat = {
    1: await seat(semifinal, { seed: 1, matchNumber: 1, sideNumber: 1 }, seedTeams[1].seasonTeamId),
    4: await seat(semifinal, { seed: 4, matchNumber: 1, sideNumber: 2 }, null),
    2: await seat(semifinal, { seed: 2, matchNumber: 2, sideNumber: 1 }, seedTeams[2].seasonTeamId),
    3: await seat(semifinal, { seed: 3, matchNumber: 2, sideNumber: 2 }, null),
  };
  const playInTeams = [await team('Play-in A'), await team('Play-in B'), await team('Play-in C'), await team('Play-in D')];
  const playInSeats = [
    await seat(playIn, { seed: null, matchNumber: 1, sideNumber: 1 }, playInTeams[0].seasonTeamId),
    await seat(playIn, { seed: null, matchNumber: 1, sideNumber: 2 }, playInTeams[1].seasonTeamId),
    await seat(playIn, { seed: null, matchNumber: 2, sideNumber: 1 }, playInTeams[2].seasonTeamId),
    await seat(playIn, { seed: null, matchNumber: 2, sideNumber: 2 }, playInTeams[3].seasonTeamId),
  ];
  return { event, externalId, playIn, semifinal, seedTeams, seedSeat, playInTeams, playInSeats, conference };
}
