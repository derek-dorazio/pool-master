/**
 * #1316 — the public event pages cost the same SQL statements for 2 offers (or pages) as for 20.
 * Each offer used to read its series' editions, and then each edition's event, sports league,
 * sport and field count, on its own: about 6 statements an offer on every cache refill.
 *
 * The offers take copies of the seeded NFL squares and bracket templates in turn, each on a series of its own with an edition next month, so every offer is shown and every
 * way of asking whether an offer could open is read with 2 offers and with 20. The pages
 * are kept by no cache here, so each run reads. `rules/testing-rules.md` §9B *Query Scaling
 * Tests* says when a route needs one.
 */
import { randomUUID } from 'crypto';
import { ContestType, NEXT_EVENT_PAGES, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { EventPageListResponseSchema, EventPageResponseSchema } from '@poolmaster/shared/dto';
import { cleanupTestData, createTestUser, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { DAY, get, okBody } from '../list-route-seeds';
import { expectConstantQueries } from '../query-scaling';
import { recordStatements } from '../statement-log';
import { participantLeagueId } from '../../support/participant-league';
import { fixtureSeasonId, keyedSlotDefinitionId, seasonSlotOfDefinition } from '../../support/event-edition';
import { SYNCED_SLOT_KEY_PREFIX, uniqueTestSlotLabel } from '../../support/test-slots';
import { createMatchRow } from '../../support/match-rows';
import { createEventOnSlots } from '../../support/slotted-events';
import { copiedTemplateRulesConfigurationId } from '../../support/rules-configuration';
import { copiedTemplateScoringConfigurationId } from '../../support/scoring-configuration';

// No mocks.

/** The slugs this file's pages take, so they can be told from the seeded ones and removed. */
const URL_SEGMENT_PREFIX = 'query-scaling';

// No copy of a page is kept, so each read below reaches the database.
beforeAll(() => setupIntegrationTests({ SYSTEM_CONFIG_CACHE_LIVE_MS: '0' }));
afterAll(async () => {
  await removeScalingPages();
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());
afterEach(() => removeScalingPages());

/** Removes this file's pages, then their setups. */
async function removeScalingPages() {
  await getPrisma().eventPage.deleteMany({ where: { urlSegment: { startsWith: URL_SEGMENT_PREFIX } } });
  await getPrisma().contestConfigTemplate.deleteMany({ where: { templateKey: { startsWith: URL_SEGMENT_PREFIX } } });
}

/** The seeded NFL squares and bracket templates, squares first. */
async function nflOfferTemplates() {
  const templates = await getPrisma().contestConfigTemplate.findMany({ where: { templateKey: { in: ['nfl-squares', 'nfl-bracket-doubling'] } } });
  return [ContestType.SQUARES, ContestType.BRACKET].map((contestType) => {
    const template = templates.find((each) => each.contestType === contestType);
    if (template === undefined) throw new Error(`The NFL has no seeded ${contestType} template.`);
    return { contestType, template };
  });
}

/**
 * A page's own copies of those templates, each listing the page's slot definition, as an offer's
 * setup does. Each asks whether it could open its own way: squares by the next game's kickoff, the
 * bracket by the event's start and its games and field.
 */
async function pageTemplateIds(suffix: string, sportLeagueCompetitionSlotId: string): Promise<string[]> {
  const prisma = getPrisma();
  const ids: string[] = [];
  for (const { contestType, template } of await nflOfferTemplates()) {
    const { id } = await prisma.contestConfigTemplate.create({
      data: {
        sportLeagueId: template.sportLeagueId, contestType, templateKey: `${URL_SEGMENT_PREFIX}-${contestType}-${suffix}`, name: template.name,
        description: template.description, sortOrder: template.sortOrder, coverageMode: template.coverageMode, active: true,
        scoringConfigurationId: await copiedTemplateScoringConfigurationId(prisma, template.scoringConfigurationId),
        rulesConfigurationId: await copiedTemplateRulesConfigurationId(prisma, template.rulesConfigurationId),
        slots: { create: { sportLeagueCompetitionSlotId } },
      },
      select: { id: true },
    });
    ids.push(id);
  }
  return ids;
}

/**
 * An active NFL page holding `offers` offers, taking the Championship Weekend setups in turn from
 * the `first`th, so 2 offers are already squares and a bracket. The page shows a slot definition
 * of its own (#2050), whose one edition is scheduled next month with one game between two teams of
 * its own, so the squares offer has a kickoff and the bracket has games and a field.
 */
async function seedPage(offers: number, displayOrder: number, first = 0) {
  const prisma = getPrisma();
  const football = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.FOOTBALL } });
  const suffix = randomUUID().slice(0, 8);
  const [{ template: { sportLeagueId } }] = await nflOfferTemplates();
  const startDate = new Date(Date.now() + 30 * DAY);
  const edition = { sportLeagueId, sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeagueId, startDate.getUTCFullYear()) };
  // The page shows the next slot of a definition of its own, the event's (#2010, #2050).
  const sportLeagueCompetitionSlotId = await keyedSlotDefinitionId(prisma, sportLeagueId, `${SYNCED_SLOT_KEY_PREFIX}SCALING_${suffix}`.toUpperCase(), { squaresEligible: true });
  const seasonSlotId = await seasonSlotOfDefinition(prisma, edition, sportLeagueCompetitionSlotId, { isTestData: true, label: uniqueTestSlotLabel(), dates: { startsAt: startDate, endsAt: null } });
  const event = await createEventOnSlots(prisma, { ...edition, name: `Scaling Weekend ${suffix}`, status: SportEventStatus.SCHEDULED, seasonSlotIds: [seasonSlotId], rounds: 1 });
  const round = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: event.id, roundNumber: 1 } } });
  const team = async (side: string) => {
    const participant = await prisma.sportLeagueParticipant.create({
      data: { sportLeagueId: await participantLeagueId(prisma, football.id), name: `${side} ${suffix}`, participantType: 'TEAM' },
    });
    return prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id } });
  };
  const [home, away] = [await team('Home'), await team('Away')];
  await createMatchRow(prisma, {
    sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1,
    teams: [away.id, home.id], isNeutralSite: true, scheduledDate: startDate,
  });
  const page = await prisma.eventPage.create({
    data: { urlSegment: `${URL_SEGMENT_PREFIX}-${suffix}`, displayOrder, sportLeagueId, sportLeagueCompetitionSlotId },
  });
  const templateIds = await pageTemplateIds(suffix, sportLeagueCompetitionSlotId);
  for (let sortOrder = 1; sortOrder <= offers; sortOrder += 1) {
    const templateId = templateIds[(first + sortOrder - 1) % templateIds.length];
    await prisma.eventPageOffer.create({ data: { eventPageId: page.id, templateId, sortOrder, isPrimary: sortOrder === 1 } });
  }
  return page;
}

/**
 * Another active NFL page with an event of its own. One page's answer reads the sport's other
 * pages too, for its next up (#3140), so each run has more than one event to read, as a real
 * sport does: the 2-offer run is not the only one reading a single event. How many other pages the
 * sport has is the list GET's dimension, pinned by its 2-pages-vs-20 case above.
 */
function seedSiblingPage() {
  return seedPage(1, 999);
}

/** What the page list's read costs, as it did before it said when to read it again (#4401). */
const EVENT_PAGES_STATEMENTS = 16;

describe('event pages cost the same statements for 2 offers as for 20', () => {
  it('GET the event page list: the same statements for 2 pages as for 20 (#1316)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/event-pages/',
      seed: async (pages) => {
        for (let index = 0; index < pages; index += 1) await seedPage(1, 1000 + index, index);
        return createTestUser();
      },
      call: (viewer) => get(`/api/v1/event-pages/?sport=${Sport.FOOTBALL}`, viewer),
      rowsShown: (response) => okBody(response, EventPageListResponseSchema).eventPages
        .filter((page) => page.urlSegment.startsWith(URL_SEGMENT_PREFIX) && page.offers.length === 1).length,
    });
  });

  it('GET the next event pages: the same statements as the list, for 2 pages coming as for 20, answering no more than the owner shows (#4674)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/event-pages/next',
      seed: async (pages) => {
        for (let index = 0; index < pages; index += 1) await seedPage(1, 1000 + index, index);
        return createTestUser();
      },
      call: (viewer) => get('/api/v1/event-pages/next', viewer),
      rowsShown: (response) => okBody(response, EventPageListResponseSchema).eventPages.filter((page) => page.urlSegment.startsWith(URL_SEGMENT_PREFIX)).length,
    });
    const viewer = await createTestUser();

    const { result, statements } = await recordStatements(() => get('/api/v1/event-pages/next', viewer));

    expect(okBody(result, EventPageListResponseSchema).eventPages).toHaveLength(NEXT_EVENT_PAGES);
    expect(statements).toHaveLength(EVENT_PAGES_STATEMENTS);
  });

  it('GET the event page list: when to read it again is the soonest time ahead that its offers show, read by no statement of its own (#4401)', async () => {
    await seedPage(2, 1000);
    const viewer = await createTestUser();

    const { result, statements } = await recordStatements(() => get(`/api/v1/event-pages/?sport=${Sport.FOOTBALL}`, viewer));

    const { eventPages, answeredAt, checkAgainAt } = okBody(result, EventPageListResponseSchema);
    const shown = eventPages.flatMap((page) => page.offers.flatMap(({ closesAt, nextSlot }) => [closesAt, nextSlot.startDate, nextSlot.endDate]));
    const ahead = shown.filter((time): time is string => time !== null && time > answeredAt).sort();
    expect(ahead.length).toBeGreaterThan(0);
    expect(checkAgainAt).toBe(ahead[0]);
    expect(statements).toHaveLength(EVENT_PAGES_STATEMENTS);
  });

  it('GET the event page list filtered by contest type: the same statements for 2 pages as for 20 (#2507)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/event-pages/',
      seed: async (pages) => {
        for (let index = 0; index < pages; index += 1) await seedPage(2, 1000 + index);
        return createTestUser();
      },
      call: (viewer) => get(`/api/v1/event-pages/?sport=${Sport.FOOTBALL}&contestType=${ContestType.SQUARES}`, viewer),
      rowsShown: (response) => okBody(response, EventPageListResponseSchema).eventPages
        .filter((page) => page.urlSegment.startsWith(URL_SEGMENT_PREFIX) && page.offers.every((offer) => offer.template.contestType === ContestType.SQUARES)).length,
    });
  });

  it('GET one event page at its full address, with its sport league: the same statements for 2 offers as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/event-pages/{sportUrlSegment}/{sportLeagueUrlSegment}/{urlSegment}',
      seed: async (offers) => {
        await seedSiblingPage();
        const page = await seedPage(offers, 1000);
        const { urlSegment: leagueSegment } = await getPrisma().sportLeague.findUniqueOrThrow({ where: { id: page.sportLeagueId } });
        return { page, leagueSegment, viewer: await createTestUser() };
      },
      call: ({ page, leagueSegment, viewer }) => get(`/api/v1/event-pages/football/${leagueSegment}/${page.urlSegment}`, viewer),
      rowsShown: (response) => okBody(response, EventPageResponseSchema).eventPage.offers.length,
    });
  });

  it('GET one event page: the same statements for 2 offers as for 20 (#1316)', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/event-pages/{sportUrlSegment}/{urlSegment}',
      seed: async (offers) => {
        await seedSiblingPage();
        return { page: await seedPage(offers, 1000), viewer: await createTestUser() };
      },
      call: ({ page, viewer }) => get(`/api/v1/event-pages/football/${page.urlSegment}`, viewer),
      rowsShown: (response) => okBody(response, EventPageResponseSchema).eventPage.offers.length,
    });
  });
});
