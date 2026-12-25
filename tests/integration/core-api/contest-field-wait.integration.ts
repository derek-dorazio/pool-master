/**
 * A contest picking from the field waits for every team of the slot it starts at (#2015), against
 * Postgres: the opening reader reads whether a Season slot's teams are all known from the event's
 * games, and the lifecycle raises a finding for a draft field contest whose first slot started
 * with a team still undecided, since it can never open. No mocks.
 */
import { randomUUID } from 'node:crypto';
import {
  ContestOpening,
  ContestOpeningReason,
  GamePickBasis,
  ProviderSyncFindingKind,
  SeasonSlotStatus,
  ContestType,
  ScoringDefinition,
  Sport,
  SportEventStatus,
} from '@poolmaster/shared/domain';
import { PrismaSportEventRepository } from '../../../packages/core-api/src/adapters';
import { contestOpening } from '../../../packages/core-api/src/modules/contest-management/contest-opening';
import { createContestOpeningReader } from '../../../packages/core-api/src/modules/contest-management/wiring';
import { asJobUnit, asWriteRoute,
  cleanupTestData,
  createTestUser,
  getAppPrisma,
  getPrisma,
  integrationEventLifecycle,
  setupIntegrationTests,
  teardownIntegrationTests, integrationAdapters,
  asRootAdminRequest,
} from '../helpers';
import { createEventOnRoundSlots, freshEventEdition } from '../../support/event-edition';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { PrismaSportEventRoundMatchRepository } from '../../../packages/core-api/src/adapters/prisma-match-repositories';
import { createMatchRow } from '../../support/match-rows';
import { passSlotKickoffs } from '../../support/clock-passes';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const DAY = 24 * 60 * 60_000;

/**
 * A released football knockout of two rounds, its field loaded: the semifinals' teams known, and
 * the final waiting for one of them. Answers each round's Season slot and a way to decide the final.
 */
async function knockout() {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const startDate = new Date(Date.now() + 7 * DAY);
  // A league of its own, since a league plays one final.
  const sport = await prisma.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
  const sportLeague = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Field Wait League ${suffix}` },
  });
  // Synced semifinal and final slots a week apart, a round in each.
  const { event, eventSlotIds: slotIds } = await createEventOnRoundSlots(prisma, { ...(await freshEventEdition(prisma, { sport: Sport.FOOTBALL, sportLeagueId: sportLeague.id })), name: `Field Wait Playoffs ${suffix}`, status: SportEventStatus.SCHEDULED }, [
    { slotKind: 'SEMIFINAL', startsAt: startDate },
    { slotKind: 'FINAL', startsAt: new Date(startDate.getTime() + 7 * DAY) },
  ], { isTestData: false });
  const slots = await Promise.all(slotIds.map(async (id) => {
    const { seasonSlot } = await prisma.sportEventSlot.findUniqueOrThrow({ where: { id }, select: { seasonSlot: { select: { id: true, sportLeagueCompetitionSlotId: true } } } });
    return { seasonSlotId: seasonSlot.id, slotDefinitionId: seasonSlot.sportLeagueCompetitionSlotId };
  }));
  const [semifinalStart, finalStart] = slots as [typeof slots[number], typeof slots[number]];
  const semifinalSlot = semifinalStart.seasonSlotId;
  const finalSlot = finalStart.seasonSlotId;
  const teams = await Promise.all([1, 2, 3, 4].map(async (seedNumber) => {
    const participant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: event.sportLeagueId, name: `Seed ${String(seedNumber)} ${suffix}`, participantType: 'TEAM' } });
    return prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id, seedNumber } });
  }));
  const [one, two, three, four] = teams.map((team) => team.id) as [string, string, string, string];
  const rounds = await prisma.sportEventRound.findMany({ where: { sportEventId: event.id }, orderBy: { roundNumber: 'asc' } });
  const [semis, final] = rounds as [typeof rounds[number], typeof rounds[number]];
  await createMatchRow(prisma, { sportEventId: event.id, sportEventRoundId: semis.id, sportEventSlotId: semis.sportEventSlotId, matchNumber: 1, teams: [four, one], isNeutralSite: false, scheduledDate: startDate });
  await createMatchRow(prisma, { sportEventId: event.id, sportEventRoundId: semis.id, sportEventSlotId: semis.sportEventSlotId, matchNumber: 2, teams: [three, two], isNeutralSite: false, scheduledDate: startDate });
  const finalGame = await createMatchRow(prisma, { sportEventId: event.id, sportEventRoundId: final.id, sportEventSlotId: final.sportEventSlotId, matchNumber: 3, teams: [one, null], isNeutralSite: true, scheduledDate: final.scheduledDate });
  // The feed places the final's other team.
  const decideFinal = () => new PrismaSportEventRoundMatchRepository(getAppPrisma()).placeSides([{ id: finalGame.id, sides: [{ sideNumber: 2, sportEventParticipantId: two }] }], new Date());
  return { event, semifinalSlot, finalSlot, semifinalStart, finalStart, decideFinal };
}

describe('createContestOpeningReader.isSlotFieldDecided against Postgres (#2015)', () => {
  it('reads a slot whose every game has both teams as decided, and one with a game still waiting for a team as not, until that team is placed', async () => {
    const { event, semifinalSlot, finalSlot, decideFinal } = await knockout();
    const reader = createContestOpeningReader(integrationAdapters());

    expect(await reader.isSlotFieldDecided(event.id, semifinalSlot)).toBe(true);
    expect(await reader.isSlotFieldDecided(event.id, finalSlot)).toBe(false);
    await decideFinal();
    expect(await reader.isSlotFieldDecided(event.id, finalSlot)).toBe(true);
  });

  it('keeps a tiered contest starting at the final waiting for its teams while a bracket and pick\'em open, and opens a tiered contest starting at the semifinals', async () => {
    const { event, semifinalStart, finalStart } = await knockout();
    const reader = createContestOpeningReader(integrationAdapters());
    const now = new Date();
    const open = (contestType: ContestType, startSlot: typeof finalStart) => contestOpening(reader, event.id, { contestType, coverage: { slotDefinitionIds: [semifinalStart.slotDefinitionId, finalStart.slotDefinitionId] }, scoring: { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: null }, startSlot }, now);

    expect(await open(ContestType.TIERED, finalStart)).toMatchObject({ opening: ContestOpening.NOT_YET, reason: ContestOpeningReason.FIELD_NOT_DECIDED });
    expect(await open(ContestType.PICK_EM, finalStart)).toMatchObject({ opening: ContestOpening.OPEN, reason: null });
    expect(await open(ContestType.BRACKET, finalStart)).not.toMatchObject({ reason: ContestOpeningReason.FIELD_NOT_DECIDED });
    expect(await open(ContestType.TIERED, semifinalStart)).toMatchObject({ opening: ContestOpening.OPEN, reason: null });
  });
});

describe('a survivor or pick\'em on an event with its field, against Postgres (#3851)', () => {
  it('waits with GAMES_NOT_SET while the event has no games, as Create contest refuses it, opens once they are stated, and waits for the spreads of a pick\'em against the spread', async () => {
    const { event, semifinalStart, finalStart } = await knockout();
    const reader = createContestOpeningReader(integrationAdapters());
    const now = new Date();
    const coverage = { slotDefinitionIds: [semifinalStart.slotDefinitionId, finalStart.slotDefinitionId] };
    const straightUp = { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 1, pickBasis: GamePickBasis.STRAIGHT_UP } } as const;
    const againstTheSpread = { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 1, pickBasis: GamePickBasis.AGAINST_THE_SPREAD } } as const;
    const open = (contestType: ContestType, scoring: typeof straightUp | typeof againstTheSpread = straightUp) => contestOpening(reader, event.id, { contestType, coverage, scoring, startSlot: semifinalStart }, now);

    // Its games are stated, none with a spread yet.
    expect(await open(ContestType.SURVIVOR)).toMatchObject({ opening: ContestOpening.OPEN, reason: null });
    expect(await open(ContestType.PICK_EM)).toMatchObject({ opening: ContestOpening.OPEN, reason: null });
    expect(await open(ContestType.PICK_EM, againstTheSpread)).toMatchObject({ opening: ContestOpening.NOT_YET, reason: ContestOpeningReason.SPREADS_NOT_SET });

    // The same released event with its field, before any game of it is stated.
    await getPrisma().sportEventRoundMatch.deleteMany({ where: { sportEventId: event.id } });
    const noGames = createContestOpeningReader(integrationAdapters());
    for (const contestType of [ContestType.SURVIVOR, ContestType.PICK_EM]) {
      expect(await contestOpening(noGames, event.id, { contestType, coverage, scoring: straightUp, startSlot: semifinalStart }, now)).toMatchObject({ opening: ContestOpening.NOT_YET, reason: ContestOpeningReason.GAMES_NOT_SET });
    }
  });
});

describe('the lifecycle\'s finding for a field contest that can never open, against Postgres (#2015)', () => {
  async function draftAtFinal(contestType: ContestType) {
    const prisma = getPrisma();
    const ready = await knockout();
    const season = await prisma.sportLeagueSeason.findUniqueOrThrow({ where: { id: ready.event.sportLeagueSeasonId }, select: { championshipYear: true } });
    const league = await prisma.league.create({ data: { cupName: 'Wait Cup', leagueCode: `FW${randomUUID().slice(0, 6).toUpperCase()}`, name: 'Field Wait League' } });
    await prisma.contest.create({
      data: {
        leagueId: league.id, sportLeagueSeasonId: ready.event.sportLeagueSeasonId, championshipYear: season.championshipYear,
        name: 'Final pool', status: 'DRAFT', contestType,
        seasonSlots: { create: { sportLeagueSeasonCompetitionSlotId: ready.finalSlot } },
      },
    });
    // The final is under way: its kickoff passed, locking its slot, with one of its teams still undecided (#3010, #3078).
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    await setSlotStatusByHand(prisma, [ready.finalSlot], SeasonSlotStatus.IN_PROGRESS, rootAdmin.user.id);
    await passSlotKickoffs(prisma, ready.event.id, ready.finalSlot);
    await asWriteRoute(() => asRootAdminRequest(() => integrationEventLifecycle().applySportEventStatusTransition({ sportEventId: ready.event.id, toStatus: SportEventStatus.IN_PROGRESS, actor: { type: 'ROOT_ADMIN' } })));
    return ready;
  }

  const findingsOf = (sportEventId: string) => getPrisma().providerSyncFinding.findMany({ where: { sportEventId, kind: ProviderSyncFindingKind.FIELD_CONTEST_CANNOT_OPEN }, select: { severity: true, status: true } });

  it('raises one open FIELD_CONTEST_CANNOT_OPEN warning for the event when a draft tiered contest\'s first slot starts with a team undecided', async () => {
    const { event } = await draftAtFinal(ContestType.TIERED);
    const sportEvent = await new PrismaSportEventRepository(getAppPrisma()).findById(event.id);
    if (sportEvent === null) throw new Error('The event was not read back.');

    await integrationEventLifecycle().activateEventContests({ sportEventId: sportEvent.id });
    await integrationEventLifecycle().activateEventContests({ sportEventId: sportEvent.id });

    expect(await findingsOf(event.id)).toEqual([{ severity: 'WARNING', status: 'OPEN' }]);
  });

  it('resolves the event\'s warning on the next sweep once the final\'s last team is placed, since the draft can open now', async () => {
    const { event, decideFinal } = await draftAtFinal(ContestType.TIERED);
    const sportEvent = await new PrismaSportEventRepository(getAppPrisma()).findById(event.id);
    if (sportEvent === null) throw new Error('The event was not read back.');
    await integrationEventLifecycle().activateEventContests({ sportEventId: sportEvent.id });

    await decideFinal();
    await asJobUnit(() => integrationEventLifecycle().activateEventContests({ sportEventId: sportEvent.id }));

    expect(await findingsOf(event.id)).toEqual([{ severity: 'WARNING', status: 'RESOLVED' }]);
  });

  it('raises nothing for a draft pick\'em contest on the same final, which picks sides', async () => {
    const { event } = await draftAtFinal(ContestType.PICK_EM);
    const sportEvent = await new PrismaSportEventRepository(getAppPrisma()).findById(event.id);
    if (sportEvent === null) throw new Error('The event was not read back.');

    await integrationEventLifecycle().activateEventContests({ sportEventId: sportEvent.id });

    expect(await findingsOf(event.id)).toEqual([]);
  });
});
