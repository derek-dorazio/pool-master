/**
 * The root admin's League page reader (#1865) against real Postgres: one sport league's latest sync
 * run of each kind, its events with their field sizes and latest runs, its structure, roster,
 * positions and conferences, and one event's page facts. Each read is asserted with a row of the
 * league it must return and a row of another league it must leave out. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ContestType, eventDatesFromSlots, ParticipantType, ProviderSyncKind, ProviderSyncRunStatus, Sport, SportEventStatus, PositionProviderCodeMeaning } from '@poolmaster/shared/domain';
import { PrismaSportLeaguePageReader } from '../../../packages/core-api/src/adapters/prisma-sport-league-page-reader';
import { cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { syncLeagueTo } from '../../support/league-sync';
import { sportRowKeys } from '../../support/sport-rows';
import { expectDefined } from '../../support/expect-defined';
import { sportPlay } from '../../support/sport-play';
import { fixtureSeasonId, keyedSlotDefinitionId, putEventInSlot, withCurrentSeason } from '../../support/event-edition';
import { deleteTestSportLeagues } from '../../support/test-slots';
import { copyContestSetups } from '../../support/contest-setups';
import { createSlottedEvent } from '../../support/slotted-events';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';

const leagues: string[] = [];
beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  const prisma = getPrisma();
  await prisma.eventPage.deleteMany({ where: { sportLeagueId: { in: leagues } } });
  await prisma.participantProviderMapping.deleteMany({ where: { sportLeagueId: { in: leagues } } });
  await prisma.providerSyncRun.deleteMany({ where: { sportLeagueId: { in: leagues } } });
  await prisma.sportLeagueSeasonParticipantTeam.deleteMany({ where: { sportLeagueId: { in: leagues } } });
  await prisma.sportLeagueSeasonTeam.deleteMany({ where: { sportLeagueId: { in: leagues } } });
  await prisma.sportEventSlot.deleteMany({ where: { sportEvent: { sportLeagueId: { in: leagues } } } });
  await prisma.sportEventParticipant.deleteMany({ where: { sportEvent: { sportLeagueId: { in: leagues } } } });
  await prisma.sportEvent.deleteMany({ where: { sportLeagueId: { in: leagues } } });
  await prisma.participant.deleteMany({ where: { sportLeagueId: { in: leagues } } });
  await deleteTestSportLeagues(prisma, leagues);
  await cleanupTestData();
  await teardownIntegrationTests();
});

const reader = () => new PrismaSportLeaguePageReader(getAppPrisma());
const at = (iso: string) => new Date(iso);

/** A league of `sportCode` (golf unless given); `synced` maps it to BALLDONTLIE's league of that sport and selects that mapping. */
async function sportLeague({ synced = false, sportCode = Sport.GOLF }: { synced?: boolean; sportCode?: Sport } = {}) {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: sportCode }, create: { sport: sportCode, ...sportRowKeys(sportCode) }, update: {} });
  const league = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sportCode), sportId: sport.id, name: `Page Reader ${randomUUID().slice(0, 8)}` },
  });
  leagues.push(league.id);
  const mappingId = synced ? await syncLeagueTo(prisma, league.id, sportCode === Sport.GOLF ? 'pga' : 'nba') : null;
  return { id: league.id, mappingId };
}

function run(input: { kind: ProviderSyncKind; createdAt: Date; sportLeagueId: string; sportEventId?: string; status?: ProviderSyncRunStatus }) {
  return getPrisma().providerSyncRun.create({
    data: { trigger: 'SCHEDULE', providerId: BALLDONTLIE_TEST_PROVIDER_ID, status: ProviderSyncRunStatus.COMPLETED, changedCount: 1, ...input },
  });
}

async function event(sportLeagueId: string, startsAt: Date) {
  const prisma = getPrisma();
  const sportLeagueSeasonId = await fixtureSeasonId(prisma, sportLeagueId, 2026);
  // Its dates as the events service works them out from its slots' (one slot starting then).
  return prisma.sportEvent.create({ data: { sportLeagueId, sportLeagueSeasonId, name: `Event ${randomUUID().slice(0, 8)}`, startDate: expectDefined(eventDatesFromSlots([{ startsAt, endsAt: null, endsAtPrecision: null }])).startDate } });
}

async function participant(sportLeagueId: string, name: string, overrides: { isTestData?: boolean; participantType?: ParticipantType } = {}) {
  return getPrisma().participant.create({ data: { sportLeagueId, name, participantType: overrides.participantType ?? ParticipantType.INDIVIDUAL, isTestData: overrides.isTestData ?? false } });
}

describe('PrismaSportLeaguePageReader.readSyncFacts', () => {
  it('returns the league\'s latest run of each kind and whether it syncs a roster and reads box scores, leaving out an older run and another league\'s', async () => {
    const prisma = getPrisma();
    const league = await sportLeague({ synced: true, sportCode: Sport.BASKETBALL });
    const other = await sportLeague({ synced: true, sportCode: Sport.BASKETBALL });
    await run({ kind: ProviderSyncKind.EVENTS, createdAt: at('2026-03-01T00:00:00Z'), sportLeagueId: league.id });
    const latestEvents = await run({ kind: ProviderSyncKind.EVENTS, createdAt: at('2026-03-02T00:00:00Z'), sportLeagueId: league.id, status: ProviderSyncRunStatus.FAILED });
    const latestField = await run({ kind: ProviderSyncKind.FIELD, createdAt: at('2026-03-01T00:00:00Z'), sportLeagueId: league.id });
    await run({ kind: ProviderSyncKind.EVENTS, createdAt: at('2026-03-05T00:00:00Z'), sportLeagueId: other.id });
    // The league's selected mapping names a position code, so the roster sync runs; the other's does not.
    const position = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code: 'G', displayOrder: 1, isFieldEligible: true } });
    await prisma.sportLeaguePositionProviderMapping.create({
      data: { sportLeagueId: league.id, meaning: PositionProviderCodeMeaning.NAMES_POSITION, sportLeaguePositionId: position.id, sportLeagueProviderMappingId: expectDefined(league.mappingId), providerCode: 'G' },
    });
    // The league offers an active contest picking players, so the box score sync runs; the other's
    // such setup is retired, so its box score sync does not.
    for (const sportLeagueId of [league.id, other.id]) await copyContestSetups(prisma, { fromSportLeagueName: 'NBA', toSportLeagueId: sportLeagueId });
    await prisma.contestConfigTemplate.updateMany({ where: { sportLeagueId: other.id, contestType: ContestType.CLUTCH_CARD }, data: { active: false } });

    const facts = await reader().readSyncFacts(league.id);
    const otherFacts = await reader().readSyncFacts(other.id);

    expect(facts?.league.id).toBe(league.id);
    expect(facts?.latestRuns.map((latest) => [latest.kind, latest.id]).sort()).toEqual([
      [ProviderSyncKind.EVENTS, latestEvents.id], [ProviderSyncKind.FIELD, latestField.id],
    ]);
    // A failed run's changed count is not shown.
    expect(facts?.latestRuns.find((latest) => latest.id === latestEvents.id)?.changedCount).toBeNull();
    expect(facts).toMatchObject({ syncsRoster: true, readsBoxScores: true });
    expect(otherFacts).toMatchObject({ syncsRoster: false, readsBoxScores: false });
    expect(otherFacts?.latestRuns.map((latest) => latest.kind)).toEqual([ProviderSyncKind.EVENTS]);
  });

  it('answers null for a sport league that does not exist', async () => {
    await expect(reader().readSyncFacts(randomUUID())).resolves.toBeNull();
  });
});

describe('PrismaSportLeaguePageReader.readEventFacts', () => {
  it('returns the league\'s events in start order with their field sizes and each event\'s latest run of each kind, leaving out another league\'s event and an older run', async () => {
    const prisma = getPrisma();
    const league = await sportLeague();
    const other = await sportLeague();
    const later = await event(league.id, at('2026-05-10T00:00:00Z'));
    const earlier = await event(league.id, at('2026-05-01T00:00:00Z'));
    await event(other.id, at('2026-05-02T00:00:00Z'));
    const golfers = await Promise.all(['One', 'Two'].map((name) => participant(league.id, `Golfer ${name}`)));
    await prisma.sportEventParticipant.createMany({ data: golfers.map((golfer) => ({ sportEventId: earlier.id, participantId: golfer.id })) });
    await run({ kind: ProviderSyncKind.SCORES, createdAt: at('2026-05-01T01:00:00Z'), sportLeagueId: league.id, sportEventId: earlier.id });
    const latestScores = await run({ kind: ProviderSyncKind.SCORES, createdAt: at('2026-05-01T02:00:00Z'), sportLeagueId: league.id, sportEventId: earlier.id });

    const facts = await reader().readEventFacts(league.id);

    expect(facts?.events.map((row) => row.id)).toEqual([earlier.id, later.id]);
    expect(facts?.fieldSizes.get(earlier.id)).toBe(2);
    expect(facts?.fieldSizes.has(later.id)).toBe(false);
    expect(facts?.latestRunsByEvent.get(earlier.id)?.map((latest) => latest.id)).toEqual([latestScores.id]);
    expect(facts?.latestRunsByEvent.has(later.id)).toBe(false);
  });
});

describe('PrismaSportLeaguePageReader.readStructure', () => {
  it('returns the league\'s phases with their competitions and slot definitions, leaving out another league\'s', async () => {
    const league = await sportLeague();
    const other = await sportLeague();
    await keyedSlotDefinitionId(getPrisma(), league.id, 'PAGE_FINAL', { phase: 'POSTSEASON', slotKind: 'FINAL' });
    await keyedSlotDefinitionId(getPrisma(), other.id, 'OTHER_FINAL', { phase: 'POSTSEASON', slotKind: 'FINAL' });

    const phases = await reader().readStructure(league.id);

    const keys = phases?.flatMap((phase) => phase.competitions.flatMap((competition) => competition.slots.map((slot) => slot.key)));
    expect(keys).toContain('PAGE_FINAL');
    expect(keys).not.toContain('OTHER_FINAL');
    await expect(reader().readStructure(randomUUID())).resolves.toBeNull();
  });
});

describe('PrismaSportLeaguePageReader.readParticipants', () => {
  it('returns the league\'s roster in name order with each one\'s feed id and current Season roster row, leaving out test participants and another league\'s', async () => {
    const prisma = getPrisma();
    const league = await sportLeague();
    const other = await sportLeague();
    const seasonId = await withCurrentSeason(prisma, league.id, 2026);
    const team = await participant(league.id, 'Bravo Team', { participantType: ParticipantType.TEAM });
    const player = await participant(league.id, 'Alpha Player');
    await participant(league.id, 'Test Player', { isTestData: true });
    await participant(other.id, 'Other Player');
    await prisma.participantProviderMapping.create({
      data: { participantId: player.id, sportLeagueId: league.id, participantType: ParticipantType.INDIVIDUAL, providerId: BALLDONTLIE_TEST_PROVIDER_ID, externalId: 'feed-7' },
    });
    const position = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code: 'G', displayOrder: 1, isFieldEligible: true } });
    const seasonTeam = await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId: seasonId, participantId: team.id } });
    await prisma.sportLeagueSeasonParticipantTeam.create({
      data: { sportLeagueId: league.id, sportLeagueSeasonId: seasonId, participantId: player.id, seasonTeamId: seasonTeam.id, sportLeaguePositionId: position.id, lastSeenAt: at('2026-04-01T00:00:00Z') },
    });

    const rows = await reader().readParticipants(league.id);

    expect(rows?.map((row) => row.participant.name)).toEqual(['Alpha Player', 'Bravo Team']);
    expect(rows?.[0]).toMatchObject({
      mapping: { externalId: 'feed-7' },
      roster: { teamId: team.id, teamName: 'Bravo Team', positionCode: 'G', rating: null, ratingAsOf: null },
    });
    expect(rows?.[1]).toMatchObject({ mapping: null, roster: null });
    await expect(reader().readParticipants(randomUUID())).resolves.toBeNull();
  });
});

describe('PrismaSportLeaguePageReader.readPositions', () => {
  it('returns the league\'s positions in display order, leaving out another league\'s', async () => {
    const prisma = getPrisma();
    const league = await sportLeague();
    const other = await sportLeague();
    await prisma.sportLeaguePosition.createMany({
      data: [
        { sportLeagueId: league.id, code: 'WR', displayOrder: 2, isFieldEligible: true },
        { sportLeagueId: league.id, code: 'QB', displayOrder: 1, isFieldEligible: true },
        { sportLeagueId: other.id, code: 'RB', displayOrder: 1, isFieldEligible: true },
      ],
    });

    await expect(reader().readPositions(league.id)).resolves.toEqual([
      expect.objectContaining({ code: 'QB', providerCodes: [] }), expect.objectContaining({ code: 'WR', providerCodes: [] }),
    ]);
    await expect(reader().readPositions(randomUUID())).resolves.toBeNull();
  });
});

describe('PrismaSportLeaguePageReader.readConferences', () => {
  it('returns the league\'s conferences in display order with their divisions, leaving out another league\'s', async () => {
    const prisma = getPrisma();
    const league = await sportLeague();
    const other = await sportLeague();
    const conference = (sportLeagueId: string, code: string, displayOrder: number) => prisma.sportLeagueConference.create({
      data: { sportLeagueId, code, name: code, description: `${code} conference`, displayOrder },
    });
    const east = await conference(league.id, 'EAST', 2);
    await conference(league.id, 'WEST', 1);
    await conference(other.id, 'NORTH', 1);
    await prisma.sportLeagueConferenceDivision.create({ data: { sportLeagueId: league.id, conferenceId: east.id, code: 'ATL', name: 'Atlantic', description: 'Atlantic division', displayOrder: 1 } });

    const conferences = await reader().readConferences(league.id);

    expect(conferences?.map((row) => [row.code, row.divisions.map((division) => division.code)])).toEqual([['WEST', []], ['EAST', ['ATL']]]);
    await expect(reader().readConferences(randomUUID())).resolves.toBeNull();
  });
});

describe('PrismaSportLeaguePageReader.readEventPageFacts', () => {
  it('returns the event with its latest runs, its field with each one\'s feed id, and the active page of its slot, leaving out another event\'s rows and an inactive page', async () => {
    const prisma = getPrisma();
    const league = await sportLeague();
    const shown = await event(league.id, at('2026-06-01T00:00:00Z'));
    const otherEvent = await event(league.id, at('2026-06-08T00:00:00Z'));
    const definitionId = await keyedSlotDefinitionId(prisma, league.id, 'PAGE_EVENT');
    await putEventInSlot(prisma, shown.id, definitionId);
    const segment = `page-${randomUUID().slice(0, 8)}`;
    await prisma.eventPage.create({ data: { urlSegment: `${segment}-off`, displayOrder: 0, isActive: false, sportLeagueId: league.id, sportLeagueCompetitionSlotId: definitionId } });
    await prisma.eventPage.create({ data: { urlSegment: segment, displayOrder: 1, sportLeagueId: league.id, sportLeagueCompetitionSlotId: definitionId } });
    const golfer = await participant(league.id, 'Field Golfer');
    const elsewhere = await participant(league.id, 'Other Event Golfer');
    await prisma.sportEventParticipant.create({ data: { sportEventId: shown.id, participantId: golfer.id, seedNumber: 3 } });
    await prisma.sportEventParticipant.create({ data: { sportEventId: otherEvent.id, participantId: elsewhere.id } });
    await prisma.participantProviderMapping.create({
      data: { participantId: golfer.id, sportLeagueId: league.id, participantType: ParticipantType.INDIVIDUAL, providerId: BALLDONTLIE_TEST_PROVIDER_ID, externalId: 'golfer-1' },
    });
    await run({ kind: ProviderSyncKind.FIELD, createdAt: at('2026-05-30T00:00:00Z'), sportLeagueId: league.id, sportEventId: shown.id });
    const latestField = await run({ kind: ProviderSyncKind.FIELD, createdAt: at('2026-05-31T00:00:00Z'), sportLeagueId: league.id, sportEventId: shown.id });
    await run({ kind: ProviderSyncKind.SCORES, createdAt: at('2026-06-09T00:00:00Z'), sportLeagueId: league.id, sportEventId: otherEvent.id });

    const facts = await reader().readEventPageFacts(shown.id);

    expect(facts?.event.id).toBe(shown.id);
    expect(facts?.latestRuns.map((latest) => latest.id)).toEqual([latestField.id]);
    expect(facts?.field).toEqual([expect.objectContaining({ name: 'Field Golfer', seedNumber: 3, mapping: { externalId: 'golfer-1', lastSeenAt: null } })]);
    expect(facts?.eventPagePath).toContain(segment);
    expect(facts?.eventPagePath).not.toContain(`${segment}-off`);
    await expect(reader().readEventPageFacts(randomUUID())).resolves.toBeNull();
  });
});

describe('PrismaSportLeaguePageReader.readUpcomingDrafts (#3458)', () => {
  it('returns each active league of the sport with its draft events and their slots, leaving out a released event, an inactive league and another sport\'s league', async () => {
    const prisma = getPrisma();
    const league = await sportLeague();
    const inactive = await sportLeague();
    await prisma.sportLeague.update({ where: { id: inactive.id }, data: { isActive: false } });
    const otherSport = await sportLeague({ sportCode: Sport.BASKETBALL });
    const startsAt = at('2027-06-01T12:00:00Z');
    const slotted = async (sportLeagueId: string, status: SportEventStatus) => createSlottedEvent(prisma, {
      sportLeagueId, sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeagueId, 2027), name: `Upcoming ${randomUUID().slice(0, 8)}`, status, slots: [{ startsAt }],
    });
    const draft = await slotted(league.id, SportEventStatus.DRAFT);
    await slotted(league.id, SportEventStatus.SCHEDULED);
    const inactiveDraft = await slotted(inactive.id, SportEventStatus.DRAFT);
    const otherSportDraft = await slotted(otherSport.id, SportEventStatus.DRAFT);

    const drafts = await reader().readUpcomingDrafts(Sport.GOLF);

    const ours = drafts.find((row) => row.league.id === league.id);
    expect(ours?.events.map((row) => ({ id: row.id, status: row.status, slots: row.slots.map((slot) => slot.startsAt) }))).toEqual([{ id: draft.id, status: SportEventStatus.DRAFT, slots: [startsAt] }]);
    expect(drafts.map((row) => row.league.id)).not.toContain(inactive.id);
    expect(drafts.flatMap((row) => row.events.map((each) => each.id))).not.toEqual(expect.arrayContaining([inactiveDraft.id]));
    expect(drafts.flatMap((row) => row.events.map((each) => each.id))).not.toEqual(expect.arrayContaining([otherSportDraft.id]));
    expect(drafts.every((row) => row.league.sport === Sport.GOLF)).toBe(true);
  });
});
