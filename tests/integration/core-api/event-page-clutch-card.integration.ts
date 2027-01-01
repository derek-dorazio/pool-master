/**
 * The Clutch Card on the public event pages (#2507) against Postgres: a player-pick offer shows
 * only where its league offers the Clutch Card, a composite-scored offer carries its league's
 * scoring profile with the weights in the profile's order, and the list filtered by contest type
 * keeps only that type's offers and the pages left with one. No mocks of the database.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ContestType, ProviderCode, ScoringDefinition, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { freshEventEdition, keyedSlotDefinitionId, seasonSlotOfDefinition } from '../../support/event-edition';
import { syncLeagueTo } from '../../support/league-sync';
import { newTemplateScoringConfigurationId } from '../../support/scoring-configuration';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { cleanupTestData, getPrisma, integrationEventPages, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';
import { newTemplateRulesConfigurationId } from '../../support/rules-configuration';
import { createEventOnSlots } from '../../support/slotted-events';
import { uniqueTestSlotLabel } from '../../support/test-slots';

/** The URL segments this file's pages take, and their templates' keys, so they can be removed before their leagues. */
const URL_SEGMENT_PREFIX = 'clutch-page';
const DAY = 24 * 60 * 60 * 1000;

let providerHadPlayerStats = false;

beforeAll(async () => {
  await setupIntegrationTests();
  const provider = await getPrisma().provider.findFirstOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { hasPlayerStats: true } });
  providerHadPlayerStats = provider.hasPlayerStats;
  await getPrisma().provider.updateMany({ where: { code: ProviderCode.BALLDONTLIE }, data: { hasPlayerStats: true } });
});
afterAll(async () => {
  // The provider row is seeded by migration and shared by every suite: put its flag back.
  await getPrisma().provider.updateMany({ where: { code: ProviderCode.BALLDONTLIE }, data: { hasPlayerStats: providerHadPlayerStats } });
  await removePages();
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(async () => {
  await removePages();
  await cleanupTestData();
});

/** Removes this file's pages and then their templates, so the cleanup can remove the leagues they were of. */
async function removePages() {
  await getPrisma().eventPage.deleteMany({ where: { urlSegment: { startsWith: URL_SEGMENT_PREFIX } } });
  await getPrisma().contestConfigTemplate.deleteMany({ where: { templateKey: { startsWith: URL_SEGMENT_PREFIX } } });
}

/** A football league of the test's own, synced to the NFL feed, naming REDZONE and the stars' tier profile when it offers the Clutch Card. */
async function league(offersClutchCard: boolean): Promise<string> {
  const prisma = getPrisma();
  const row = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Clutch page ${randomUUID().slice(0, 8)}` });
  await syncLeagueTo(prisma, row.id, 'nfl');
  if (offersClutchCard) {
    const scoring = await prisma.platformScoringProfile.findUniqueOrThrow({ where: { code: 'REDZONE' }, select: { id: true } });
    const rating = await prisma.platformRatingProfile.findUniqueOrThrow({ where: { code: 'STANDARD' }, select: { id: true } });
    const stars = await prisma.platformTierProfile.findUniqueOrThrow({ where: { code: 'CLUTCH_CARD_STARS' }, select: { id: true } });
    await prisma.sportLeague.update({ where: { id: row.id }, data: { platformScoringProfileId: scoring.id, platformRatingProfileId: rating.id, playerPlatformTierProfileId: stars.id } });
  }
  return row.id;
}

/**
 * An active page of the league holding a Clutch Card offer scored by composite total, and a tiered
 * offer first when asked, shown with a slot whose one event starts `daysAhead` days from now.
 */
async function page(sportLeagueId: string, options: { daysAhead: number; withTiered?: boolean }) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const startDate = new Date(Date.now() + options.daysAhead * DAY);
  const definitionId = await keyedSlotDefinitionId(prisma, sportLeagueId, `CLUTCH_PAGE_${suffix}`.toUpperCase(), { phase: 'POSTSEASON' });
  const edition = await freshEventEdition(prisma, { sport: Sport.FOOTBALL, sportLeagueId, championshipYear: startDate.getUTCFullYear() });
  // A test slot's dates are a root admin's: the page is dated by the slot (#2623), and its event by it.
  const seasonSlotId = await seasonSlotOfDefinition(prisma, edition, definitionId, { isTestData: true, label: uniqueTestSlotLabel(), dates: { startsAt: startDate, endsAt: null } });
  await createEventOnSlots(prisma, { ...edition, name: `Clutch Weekend ${suffix}`, status: SportEventStatus.SCHEDULED, seasonSlotIds: [seasonSlotId] });
  const row = await prisma.eventPage.create({
    data: { urlSegment: `${URL_SEGMENT_PREFIX}-${suffix}`, displayOrder: 1000, sportLeagueId, sportLeagueCompetitionSlotId: definitionId },
  });
  let sortOrder = 1;
  if (options.withTiered === true) {
    const tiered = await prisma.contestConfigTemplate.create({
      data: {
        scoringConfigurationId: await newTemplateScoringConfigurationId(prisma),
        sportLeagueId, contestType: ContestType.TIERED, templateKey: `${URL_SEGMENT_PREFIX}-tiered-${suffix}`, name: 'Tiered',
        description: 'A test setup.', sortOrder: 1, coverageMode: 'ONE_SLOT', active: true,
        rulesConfigurationId: await newTemplateRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 }),
        slots: { create: { sportLeagueCompetitionSlotId: definitionId } },
      },
      select: { id: true },
    });
    await prisma.eventPageOffer.create({ data: { eventPageId: row.id, templateId: tiered.id, sortOrder, isPrimary: true } });
    sortOrder += 1;
  }
  const clutch = await prisma.contestConfigTemplate.create({
    data: {
      scoringConfigurationId: await newTemplateScoringConfigurationId(prisma, { scoringDefinition: ScoringDefinition.COMPOSITE_TOTAL, settings: {} }),
      sportLeagueId, contestType: ContestType.CLUTCH_CARD, templateKey: `${URL_SEGMENT_PREFIX}-clutch-${suffix}`, name: 'Clutch Card',
      description: 'A test setup.', sortOrder: 2, coverageMode: 'ONE_SLOT', active: true,
      rulesConfigurationId: await newTemplateRulesConfigurationId(prisma, { contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 4 }),
      slots: { create: { sportLeagueCompetitionSlotId: definitionId } },
    },
    select: { id: true },
  });
  await prisma.eventPageOffer.create({ data: { eventPageId: row.id, templateId: clutch.id, sortOrder, isPrimary: sortOrder === 1 } });
  return { id: row.id, sportLeagueId };
}

/** The scratch pages this file made, as the service lists them. */
async function listed(contestType?: ContestType) {
  const views = await integrationEventPages().listUpcomingPages(Sport.FOOTBALL, contestType);
  return views.filter((view) => view.page.urlSegment.startsWith(URL_SEGMENT_PREFIX));
}

describe('The Clutch Card on the event pages (#2507)', () => {
  it('shows a page\'s Clutch Card offer only where its league offers the Clutch Card, keeping the page\'s other offers', async () => {
    const offering = await page(await league(true), { daysAhead: 30, withTiered: true });
    const notOffering = await page(await league(false), { daysAhead: 30, withTiered: true });

    const views = await listed();

    expect(views.map((view) => [view.page.id, view.offers.map((each) => each.offer.template.contestType)])).toEqual(expect.arrayContaining([
      [offering.id, [ContestType.TIERED, ContestType.CLUTCH_CARD]],
      [notOffering.id, [ContestType.TIERED]],
    ]));
  });

  it('gives a Clutch Card offer its league\'s scoring profile, the weights in the profile\'s order, and the tiered offer beside it none', async () => {
    const offering = await page(await league(true), { daysAhead: 30, withTiered: true });
    const redzone = await getPrisma().platformScoringProfile.findUniqueOrThrow({
      where: { code: 'REDZONE' },
      select: { weights: { select: { stat: true, points: true, perUnits: true }, orderBy: { orderIndex: 'asc' } } },
    });

    const [view] = (await listed()).filter((each) => each.page.id === offering.id);

    expect(view.offers.map((each) => [each.offer.template.contestType, each.scoringProfile])).toEqual([
      [ContestType.TIERED, null],
      [ContestType.CLUTCH_CARD, { code: 'REDZONE', weights: redzone.weights }],
    ]);
  });

  it('keeps only the Clutch Card offers with the contest type filter, drops a page left with none, and dates the upcoming pages by their Clutch Card offer, soonest first', async () => {
    const clutchLeague = await league(true);
    const later = await page(clutchLeague, { daysAhead: 40, withTiered: true });
    const sooner = await page(clutchLeague, { daysAhead: 20 });
    const notOffering = await page(await league(false), { daysAhead: 10, withTiered: true });

    const upcoming = await listed(ContestType.CLUTCH_CARD);

    expect(upcoming.map((view) => view.page.id)).not.toContain(notOffering.id);
    expect(upcoming.every((view) => view.offers.every((each) => each.offer.template.contestType === ContestType.CLUTCH_CARD))).toBe(true);
    expect(upcoming.map((view) => view.page.id)).toEqual([sooner.id, later.id]);
  });
});

describe('PrismaPlatformScoringProfileRepository.findBySportLeague (#2507)', () => {
  it('reads each league\'s scoring profile with its weights in the profile\'s order in one read, leaving out a league naming none', async () => {
    const named = await league(true);
    const unnamed = await league(false);
    const redzone = await getPrisma().platformScoringProfile.findUniqueOrThrow({
      where: { code: 'REDZONE' },
      select: { weights: { select: { stat: true, points: true, perUnits: true, orderIndex: true }, orderBy: { orderIndex: 'asc' } } },
    });

    const profiles = await integrationOwners().profiles.platformScoringProfiles.findBySportLeague([named, unnamed, named]);

    expect([...profiles.keys()]).toEqual([named]);
    expect(profiles.get(named)).toEqual({ code: 'REDZONE', weights: redzone.weights.map(({ stat, points, perUnits }) => ({ stat, points, perUnits })) });
    expect(redzone.weights.map((weight) => weight.orderIndex)).toEqual([...redzone.weights.map((weight) => weight.orderIndex)].sort((left, right) => left - right));
  });

  it('reads nothing for no league', async () => {
    expect(await integrationOwners().profiles.platformScoringProfiles.findBySportLeague([])).toEqual(new Map());
  });
});
