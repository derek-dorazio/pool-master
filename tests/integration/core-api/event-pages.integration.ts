/**
 * Event pages (#1007) against Postgres: the pages and offers the migrations seed, the Season slots
 * of a slot definition the pages read (#2010), and whether a squares offer still has a game to be
 * played on. No mocks.
 */
import { randomUUID } from 'node:crypto';
import {
  Sport,
  SportEventStatus,
  URL_SEGMENT_PATTERN,
  StartPrecision,
} from '@poolmaster/shared/domain';
import { PrismaEventPageRepository } from '../../../packages/core-api/src/adapters';
import { createContestOpeningReader } from '../../../packages/core-api/src/modules/contest-management/wiring';
import {
  cleanupTestData,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests, integrationAdapters } from '../helpers';
import { freshEventEdition, putEventInSlot, keyedSlotDefinitionId, seasonSlotOfDefinition } from '../../support/event-edition';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { createMatchRow } from '../../support/match-rows';
import { participantLeagueIdForSport } from '../../support/participant-league';
import { expectSameStatementCount } from '../query-scaling';
import { gameLocksAt } from '../event-locks';
import { expectDefined } from '../../support/expect-defined';
import { newScoringConfigurationId } from '../../support/scoring-configuration';
import { copiedRulesConfigurationId } from '../../support/rules-configuration';
import { createSlottedEvent, createEventRounds, createEventOnSlots } from '../../support/slotted-events';
import { uniqueTestSlotLabel, dateSyncedSlot } from '../../support/test-slots';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const NOW = new Date('2030-01-10T12:00:00.000Z');

/** The seeded Championship Weekend's sport league and slot definition, for a scratch page to show (#2050). */
async function shownSlot(): Promise<{ sportLeagueId: string; sportLeagueCompetitionSlotId: string }> {
  return getPrisma().eventPage.findFirstOrThrow({ where: { urlSegment: 'championship-weekend' }, select: { sportLeagueId: true, sportLeagueCompetitionSlotId: true } });
}

describe('Seeded event pages', () => {
  it('seeds Championship Weekend with NFL Squares, primary, and the conference finals Clutch Card, shown with the conference championships slot, and no bracket, since a bracket is picked from the first round', async () => {
    const pages = new PrismaEventPageRepository(getAppPrisma());

    const page = await pages.findByUrlSegments({ sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' });
    const offers = await pages.findOffers([page?.id ?? '']);
    const definition = await getPrisma().sportLeagueCompetitionSlot.findUnique({ where: { id: page?.sportLeagueCompetitionSlotId ?? '' } });

    // The page names the slot definition (#2050); its offers carry only their setup.
    expect([page?.isActive, page?.redirectTo, page?.sportLeagueName, definition?.key]).toEqual([true, null, 'NFL', 'SEMIFINAL']);
    expect(offers.map((offer) => [offer.template.templateKey, offer.isPrimary])).toEqual([['nfl-squares', true], ['nfl-clutch-card-conference-finals', false]]);
  });

  it('gives every page a valid URL segment and exactly one primary offer, and every offer an active template of the page\'s sport league', async () => {
    const rows = await getPrisma().eventPage.findMany({
      include: { sportLeague: { include: { sport: true } }, offers: { include: { template: true } } },
    });

    expect(rows.length).toBeGreaterThan(0);
    const problems = rows.flatMap((page) => [
      ...(URL_SEGMENT_PATTERN.test(page.urlSegment) ? [] : [`${page.urlSegment}: not a valid URL segment`]),
      ...(page.offers.filter((offer) => offer.isPrimary).length === 1 ? [] : [`${page.urlSegment}: not exactly one primary offer`]),
      ...page.offers.flatMap((offer) => [
        ...(offer.template.active ? [] : [`${page.urlSegment}: ${offer.template.templateKey} is inactive`]),
        ...(offer.template.sportLeagueId === page.sportLeagueId ? [] : [`${page.urlSegment}: ${offer.template.templateKey} is another sport league's`]),
      ]),
    ]);
    expect(problems).toEqual([]);
  });

  it('refuses a URL segment that is not lower case words joined by single dashes', async () => {
    const prisma = getPrisma();

    await expect(prisma.eventPage.create({ data: { urlSegment: 'The-Masters', displayOrder: 1, ...(await shownSlot()) } })).rejects.toThrow();
    await expect(prisma.eventPage.create({ data: { urlSegment: 'the--masters', displayOrder: 1, ...(await shownSlot()) } })).rejects.toThrow();
  });

  it('refuses a second page with a URL segment another page has, whatever its sport league, so no two pages share an address', async () => {
    const prisma = getPrisma();
    const golfSlot = await prisma.sportLeagueCompetitionSlot.findFirstOrThrow({
      where: { sportLeague: { sport: { sport: Sport.GOLF } } },
      select: { sportLeagueId: true, id: true },
    });

    await expect(prisma.eventPage.create({
      data: { urlSegment: 'championship-weekend', displayOrder: 1, sportLeagueId: golfSlot.sportLeagueId, sportLeagueCompetitionSlotId: golfSlot.id },
    })).rejects.toThrow();
  });
});

describe('PrismaEventPageRepository page reads', () => {
  it('reads a retired page with the address it redirects to, and null for an address with no page', async () => {
    const prisma = getPrisma();
    const pages = new PrismaEventPageRepository(getAppPrisma());
    const target = await prisma.eventPage.create({ data: { urlSegment: `target-${randomUUID()}`, displayOrder: 998, ...(await shownSlot()) } });
    const retired = await prisma.eventPage.create({
      data: { urlSegment: `retired-${randomUUID()}`, displayOrder: 999, isActive: false, redirectToPageId: target.id, ...(await shownSlot()) },
    });
    try {
      await expect(pages.findByUrlSegments({ sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: retired.urlSegment })).resolves.toMatchObject({
        isActive: false,
        redirectTo: { sport: Sport.FOOTBALL, sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: target.urlSegment },
      });
      await expect(pages.findByUrlSegments({ sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: `missing-${randomUUID()}` })).resolves.toBeNull();
      // A page's sport is its sport league's: the NFL's page is at no other sport's address.
      await expect(pages.findByUrlSegments({ sportUrlSegment: 'golf', sportLeagueUrlSegment: 'nfl', urlSegment: retired.urlSegment })).resolves.toBeNull();
      // Nor at another league's (#2466).
      await expect(pages.findByUrlSegments({ sportUrlSegment: 'football', sportLeagueUrlSegment: 'ncaaf', urlSegment: retired.urlSegment })).resolves.toBeNull();
      // The address from before the league was in it finds the page by its unique segment.
      await expect(pages.findByUrlSegments({ sportUrlSegment: 'football', sportLeagueUrlSegment: null, urlSegment: retired.urlSegment }))
        .resolves.toMatchObject({ id: retired.id, sportLeagueUrlSegment: 'nfl' });
    } finally {
      await prisma.eventPage.delete({ where: { id: retired.id } });
      await prisma.eventPage.delete({ where: { id: target.id } });
    }
  });

  it('reads no offers for no pages and no Season slots for no slot definitions', async () => {
    const pages = new PrismaEventPageRepository(getAppPrisma());

    await expect(pages.findOffers([])).resolves.toEqual([]);
    await expect(pages.findSlotsNotOver([], NOW)).resolves.toEqual([]);
  });
});

describe('Event page offers', () => {
  /** A throwaway golf page with the seeded primary offer's league and a copy of its template, removed after. */
  async function scratchPage(templateActive: boolean) {
    const prisma = getPrisma();
    const seeded = await prisma.eventPageOffer.findFirstOrThrow({ where: { isPrimary: true, eventPage: { urlSegment: 'championship-weekend' } }, include: { template: true, eventPage: true } });
    const template = seeded.template;
    const copy = await prisma.contestConfigTemplate.create({
      data: {
        scoringConfigurationId: await newScoringConfigurationId(prisma),
        sportLeagueId: template.sportLeagueId,
        contestType: template.contestType,
        templateKey: `event-page-${randomUUID()}`,
        name: template.name,
        description: template.description,
        sortOrder: template.sortOrder,
        coverageMode: template.coverageMode,
        active: templateActive,
        rulesConfigurationId: await copiedRulesConfigurationId(prisma, template.rulesConfigurationId),
      },
    });
    const page = await prisma.eventPage.create({
      data: { urlSegment: `scratch-${randomUUID()}`, displayOrder: 999, sportLeagueId: seeded.eventPage.sportLeagueId, sportLeagueCompetitionSlotId: seeded.eventPage.sportLeagueCompetitionSlotId },
    });
    const offer = (sortOrder: number, isPrimary: boolean) => prisma.eventPageOffer.create({
      data: { eventPageId: page.id, templateId: copy.id, sortOrder, isPrimary },
    });
    const remove = async () => {
      await prisma.eventPage.delete({ where: { id: page.id } });
      await prisma.contestConfigTemplate.delete({ where: { id: copy.id } });
    };
    return { page, offer, remove };
  }

  it('refuses a second primary offer on one page, so one event alone heads it', async () => {
    const { offer, remove } = await scratchPage(true);
    try {
      await offer(1, true);
      await offer(2, false);

      await expect(offer(3, true)).rejects.toThrow();
    } finally {
      await remove();
    }
  });

  it('leaves out an offer whose setup is inactive, as Create contest refuses it', async () => {
    const { page, offer, remove } = await scratchPage(false);
    try {
      await offer(1, true);

      expect(await new PrismaEventPageRepository(getAppPrisma()).findOffers([page.id])).toEqual([]);
    } finally {
      await remove();
    }
  });

  it('leaves out the offers of a page in a switched-off sport league, so no page or start link offers a league no provider syncs', async () => {
    const prisma = getPrisma();
    const golf = await prisma.sport.findFirstOrThrow({ where: { sport: Sport.GOLF } });
    const switchedOff = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.GOLF), sportId: golf.id, name: `Switched off ${randomUUID()}`, isActive: false } });
    const template = await prisma.contestConfigTemplate.findFirstOrThrow({ where: { active: true, sportLeague: { sport: { sport: Sport.GOLF } } } });
    const definitionId = await keyedSlotDefinitionId(prisma, switchedOff.id, 'SCRATCH');
    const page = await prisma.eventPage.create({
      data: { urlSegment: `switched-off-${randomUUID()}`, displayOrder: 999, sportLeagueId: switchedOff.id, sportLeagueCompetitionSlotId: definitionId },
    });
    try {
      await prisma.eventPageOffer.create({ data: { eventPageId: page.id, templateId: template.id, sortOrder: 1, isPrimary: true } });

      expect(await new PrismaEventPageRepository(getAppPrisma()).findOffers([page.id])).toEqual([]);
    } finally {
      await prisma.eventPage.delete({ where: { id: page.id } });
      await prisma.sportLeagueCompetitionSlot.deleteMany({ where: { sportLeagueId: switchedOff.id } });
      await prisma.sportLeaguePhase.deleteMany({ where: { sportLeagueId: switchedOff.id } });
      await prisma.sportLeague.delete({ where: { id: switchedOff.id } });
    }
  });
});

describe('PrismaEventPageRepository.findActiveOfEvents', () => {
  /** `count` active pages, each on a slot definition of its own that an event of its own plays, in display order. */
  async function pagesWithEvents(count: number) {
    const prisma = getPrisma();
    const { sportLeagueId } = await freshEventEdition(prisma);
    const made = [];
    for (let index = 0; index < count; index += 1) {
      const definitionId = await keyedSlotDefinitionId(prisma, sportLeagueId, `PAGE_OF_EVENT_${randomUUID().replace(/-/g, '_').toUpperCase()}`);
      const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { championshipYear: 2040 })), status: SportEventStatus.SCHEDULED, name: `Page event ${randomUUID()}`, slots: [{ startsAt: new Date('2040-01-09T18:00:00.000Z') }] });
      await putEventInSlot(prisma, event.id, definitionId, { isTestData: false });
      const page = await prisma.eventPage.create({ data: { urlSegment: `of-event-${randomUUID()}`, displayOrder: 900 + index, sportLeagueId, sportLeagueCompetitionSlotId: definitionId } });
      made.push({ page, eventId: event.id });
    }
    return made;
  }
  const removePages = (made: Awaited<ReturnType<typeof pagesWithEvents>>) => getPrisma().eventPage.deleteMany({ where: { id: { in: made.map(({ page }) => page.id) } } });

  it('answers the active pages showing a slot of one of the events, in display order, not a retired page or another event\'s, and none for no events', async () => {
    const pages = new PrismaEventPageRepository(getAppPrisma());
    const made = await pagesWithEvents(4);
    const [first, second, retired] = made.map((each) => expectDefined(each));
    try {
      await getPrisma().eventPage.update({ where: { id: expectDefined(retired).page.id }, data: { isActive: false } });

      const found = await pages.findActiveOfEvents([second, first, retired].map((each) => expectDefined(each).eventId));

      expect(found.map((page) => page.id)).toEqual([expectDefined(first).page.id, expectDefined(second).page.id]);
      await expect(pages.findActiveOfEvents([])).resolves.toEqual([]);
    } finally {
      await removePages(made);
    }
  });

  it('sends the same statements for 2 events as for 20', async () => {
    const all: Awaited<ReturnType<typeof pagesWithEvents>> = [];
    try {
      await expectSameStatementCount({
        seed: async (count) => {
          const made = await pagesWithEvents(count);
          all.push(...made);
          return made.map(({ eventId }) => eventId);
        },
        call: (eventIds) => new PrismaEventPageRepository(getAppPrisma()).findActiveOfEvents(eventIds),
        rowsShown: (found) => found.length,
      });
    } finally {
      await removePages(all);
    }
  });
});

describe('PrismaEventPageRepository.findSlotsNotOver', () => {
  it('reads each slot definition asked for in one read, in the order asked: the event under way first, then the rest soonest first, leaving out finished ones and other definitions', async () => {
    const prisma = getPrisma();
    const { sportLeagueId } = await freshEventEdition(prisma);
    const key = `EVENT_PAGE_${randomUUID().replace(/-/g, '_').toUpperCase()}`;
    const asked = await keyedSlotDefinitionId(prisma, sportLeagueId, key);
    const other = await keyedSlotDefinitionId(prisma, sportLeagueId, `${key}_OTHER`);
    const make = async (definitionId: string, name: string, championshipYear: number, status: SportEventStatus, startDate: string) => {
      const edition = await freshEventEdition(prisma, { championshipYear });
      // A test slot's dates are a root admin's, and its event's come from it.
      const seasonSlotId = await seasonSlotOfDefinition(prisma, edition, definitionId, { isTestData: true, label: uniqueTestSlotLabel(), dates: { startsAt: new Date(startDate), endsAt: null } });
      await createEventOnSlots(prisma, { ...edition, status, name, seasonSlotIds: [seasonSlotId] });
    };
    await make(asked, `${key} 2025`, 2025, SportEventStatus.COMPLETED, '2025-04-10T12:00:00.000Z');
    await make(asked, `${key} 2028`, 2028, SportEventStatus.DRAFT, '2028-04-10T12:00:00.000Z');
    await make(asked, `${key} 2027`, 2027, SportEventStatus.SCHEDULED, '2027-04-10T12:00:00.000Z');
    await make(asked, `${key} 2026`, 2026, SportEventStatus.IN_PROGRESS, '2026-04-10T12:00:00.000Z');
    await make(asked, `${key} 2029`, 2029, SportEventStatus.CANCELLED, '2029-04-10T12:00:00.000Z');
    await make(other, `${key} other 2027`, 2027, SportEventStatus.SCHEDULED, '2027-01-10T12:00:00.000Z');
    const unasked = await keyedSlotDefinitionId(prisma, sportLeagueId, `${key}_EMPTY`);

    const slots = await new PrismaEventPageRepository(getAppPrisma()).findSlotsNotOver([other, asked, unasked], NOW);

    expect(slots.map((each) => each.map((slot) => [slot.name, slot.championshipYear]))).toEqual([
      [[`${key} other 2027`, 2027]],
      [[`${key} 2026`, 2026], [`${key} 2027`, 2027], [`${key} 2028`, 2028]],
      [],
    ]);
  });
});

describe('PrismaEventPageRepository.findSlotsNotOver dates a slot by its own dates and status, never its event\'s (#2623)', () => {
  /** A one-event postseason: the event starts with Wild Card weekend and is under way. */
  async function postseasonEvent(prisma: ReturnType<typeof getPrisma>, championshipYear: number) {
    return createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { championshipYear })), status: SportEventStatus.IN_PROGRESS, name: `Playoffs ${championshipYear} ${randomUUID()}`, slots: [{ startsAt: new Date(`${championshipYear}-01-09T18:00:00.000Z`) }] });
  }

  it('gives the Championship Weekend slot its own dates and leaves it not started while the event plays Wild Card weekend', async () => {
    const prisma = getPrisma();
    const { sportLeagueId } = await freshEventEdition(prisma);
    const definitionId = await keyedSlotDefinitionId(prisma, sportLeagueId, `CONF_${randomUUID().replace(/-/g, '_').toUpperCase()}`);
    const event = await postseasonEvent(prisma, 2031);
    const seasonSlotId = await putEventInSlot(prisma, event.id, definitionId, { isTestData: false });
    await dateSyncedSlot(prisma, seasonSlotId, { startsAt: new Date('2031-01-25T20:00:00.000Z'), endsAt: new Date('2031-01-26T03:00:00.000Z') });

    const [slots] = await new PrismaEventPageRepository(getAppPrisma()).findSlotsNotOver([definitionId], new Date('2031-01-11T12:00:00.000Z'));

    expect(slots).toEqual([expect.objectContaining({
      seasonSlotId,
      startDate: new Date('2031-01-25T20:00:00.000Z'),
      endDate: new Date('2031-01-26T03:00:00.000Z'),
      hasStarted: false,
    })]);
  });

  it('dates a slot with no game placed yet by its published window, else leaves it undated, and puts a started slot first and an undated one last', async () => {
    const prisma = getPrisma();
    const { sportLeagueId } = await freshEventEdition(prisma);
    const definitionId = await keyedSlotDefinitionId(prisma, sportLeagueId, `ROUND_${randomUUID().replace(/-/g, '_').toUpperCase()}`);
    const slotOf = async (championshipYear: number, data: Parameters<typeof prisma.sportLeagueSeasonCompetitionSlot.update>[0]['data']) => {
      const seasonSlotId = await putEventInSlot(prisma, (await postseasonEvent(prisma, championshipYear)).id, definitionId, { isTestData: false });
      await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: seasonSlotId }, data });
      return seasonSlotId;
    };
    const undated = await slotOf(2034, {});
    const windowed = await slotOf(2033, { windowStartsAt: new Date('2033-01-22T00:00:00.000Z'), windowEndsAt: new Date('2033-01-24T00:00:00.000Z'), windowStatus: 'TENTATIVE' });
    const started = await slotOf(2032, { status: 'IN_PROGRESS', startsAt: new Date('2032-01-24T20:00:00.000Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2032-01-25T03:00:00.000Z'), endsAtPrecision: StartPrecision.DATE_TIME });
    const finished = await slotOf(2031, { status: 'COMPLETED', startsAt: new Date('2031-01-25T20:00:00.000Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date('2031-01-26T03:00:00.000Z'), endsAtPrecision: StartPrecision.DATE_TIME });

    const [slots] = await new PrismaEventPageRepository(getAppPrisma()).findSlotsNotOver([definitionId], new Date('2032-01-24T21:00:00.000Z'));

    expect(expectDefined(slots).map((slot) => [slot.seasonSlotId, slot.startDate, slot.endDate, slot.hasStarted])).toEqual([
      [started, new Date('2032-01-24T20:00:00.000Z'), new Date('2032-01-25T03:00:00.000Z'), true],
      [windowed, new Date('2033-01-22T00:00:00.000Z'), new Date('2033-01-24T00:00:00.000Z'), false],
      [undated, null, null, false],
    ]);
    expect(expectDefined(slots).map((slot) => slot.seasonSlotId)).not.toContain(finished);
  });
});

describe('createContestOpeningReader.nextSquaresLock', () => {
  it('gives the lock of the next game a squares contest could still be played on, the job\'s lock before its kickoff, and none once the last is cancelled', async () => {
    const prisma = getPrisma();
    const edition = await freshEventEdition(prisma, { sport: Sport.FOOTBALL });
    // A slot whose Games take squares (#2050).
    const definitionId = await keyedSlotDefinitionId(prisma, edition.sportLeagueId, `SQUARES_${randomUUID().replace(/-/g, '_').toUpperCase()}`, { squaresEligible: true });
    const seasonSlotId = await seasonSlotOfDefinition(prisma, edition, definitionId, { isTestData: true, label: uniqueTestSlotLabel(), dates: { startsAt: new Date('2030-01-09T18:00:00.000Z'), endsAt: null } });
    const sportEvent = await createEventOnSlots(prisma, { ...edition, name: 'Event page squares', status: SportEventStatus.IN_PROGRESS, seasonSlotIds: [seasonSlotId] });
    const [round] = await createEventRounds(prisma, sportEvent.id, 1);
    // Each match with its Game 1, which a squares contest is played on (#2050).
    const onRound = { sportEventId: sportEvent.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, teams: [null, null] as const, isNeutralSite: false };
    // A played game has both its teams.
    const participantLeagueId = await participantLeagueIdForSport(prisma, Sport.FOOTBALL);
    const played = await Promise.all(['Away', 'Home'].map(async (name, index) => {
      const participant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: participantLeagueId, participantType: 'TEAM', name: `Event page squares ${name}` } });
      return (await prisma.sportEventParticipant.create({ data: { sportEventId: sportEvent.id, participantId: participant.id, ranking: index + 1 } })).id;
    })) as [string, string];
    await createMatchRow(prisma, { ...onRound, teams: played, matchNumber: 1, scheduledDate: sportEvent.startDate, result: { winnerSideNumber: 1, scores: [24, 17] } });
    const ahead = await createMatchRow(prisma, { ...onRound, matchNumber: 2, scheduledDate: new Date('2030-01-24T20:00:00.000Z') });
    const reader = createContestOpeningReader(integrationAdapters());
    const state = await reader.findById(sportEvent.id);
    if (state === null) throw new Error('The event was not read back.');

    const aheadGame = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: ahead.id, gameNumber: 1 }, select: { id: true } });
    const aheadLock = expectDefined(await gameLocksAt(aheadGame.id), 'lock');
    expect(aheadLock.getTime()).toBeLessThan(new Date('2030-01-24T20:00:00.000Z').getTime());
    expect(await reader.nextSquaresLock(state, NOW)).toEqual(aheadLock);
    await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventRoundMatchId: ahead.id }, data: { status: 'CANCELLED' } });
    expect(await reader.nextSquaresLock(state, NOW)).toBeNull();
  });
});
