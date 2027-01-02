/**
 * What Create contest's Set up is told of each contest type on an event (#4378, #4569): the preset
 * it starts from, what it waits for, whether it needs a game chosen, the tiers it picks from and
 * whether its picks can be previewed. On a golf tournament and a football week, and each checked
 * against what createContest and the pick preview themselves answer.
 */
import { randomUUID } from 'node:crypto';
import { ContestOpeningReason, ContestType, PickPreviewRefusal, SportEventStatus, tieredRosterChoices, type ContestScoring } from '@poolmaster/shared/domain';
import { CreateContestSetUpResponseSchema } from '@poolmaster/shared/dto';
import { expectDefined } from '../../support/expect-defined';
import { setUpStartsOf } from '../../support/set-up-starts';
import { cleanupTestData, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { DAY, get, okBody, seedEventWithField, seedFootballWeek, seedLeagueWithTeams, seedTiers } from '../list-route-seeds';
import { makeSeasonCurrent } from '../../support/current-season';
import { tierSetSlot, valueByHand } from '../../support/event-tier-sets';
import { priceTierSetIn } from '../../support/budget-pricing';
import { newTemplateScoringConfigurationId, PICK_EM_SCORING, TEST_SCORING } from '../../support/scoring-configuration';
import { SQUARES_SCORING } from '../../support/scoring-fixtures';
import { newTemplateRulesConfigurationId, testRules } from '../../support/rules-configuration';

// No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());
// The setups hold their sports league, which the cleanup would otherwise empty; a contest made
// from one lets go of it first.
afterEach(async () => {
  const ours = { templateKey: { startsWith: TEMPLATE_KEY } };
  await getPrisma().contestConfiguration.deleteMany({ where: { template: ours } });
  await getPrisma().contestConfigTemplate.deleteMany({ where: ours });
});

const TEMPLATE_KEY = 'offering-facts';

interface Setup {
  name: string;
  contestType: ContestType;
  scoring?: ContestScoring;
  isDefault?: boolean;
}

/** One-slot setups, in the order given, listing the event's slot, its Season the current one; answers each setup's name by its template's id. */
async function offerSetups(event: { id: string; sportLeagueId: string; sportLeagueSeasonId: string }, setups: readonly Setup[]) {
  const prisma = getPrisma();
  await makeSeasonCurrent(prisma, event.sportLeagueId, event.sportLeagueSeasonId);
  const slot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } });
  const names = new Map<string, string>();
  for (const [sortOrder, setup] of setups.entries()) {
    const template = await prisma.contestConfigTemplate.create({
      data: {
        scoringConfigurationId: await newTemplateScoringConfigurationId(prisma, setup.scoring ?? TEST_SCORING),
        rulesConfigurationId: await newTemplateRulesConfigurationId(prisma, testRules(setup.contestType)),
        sportLeagueId: event.sportLeagueId,
        coverageMode: 'ONE_SLOT',
        contestType: setup.contestType,
        templateKey: `${TEMPLATE_KEY}-${randomUUID().slice(0, 8)}`,
        name: setup.name,
        description: 'An offering-facts fixture.',
        sortOrder,
        isDefault: setup.isDefault ?? false,
        slots: { create: [{ sportLeagueCompetitionSlotId: slot.seasonSlot.sportLeagueCompetitionSlotId }] },
      },
    });
    names.set(template.id, setup.name);
  }
  return names;
}

type League = Awaited<ReturnType<typeof seedLeagueWithTeams>>;

/** What the league can set up on the event: each contest type's own facts, and our setups' starts by setup name. */
async function setUpOn(eventId: string, { league, commissioner }: League, names: ReadonlyMap<string, string>) {
  const answer = okBody(await get(`/api/v1/leagues/${league.id}/contest-management/set-up?sportEventId=${eventId}`, commissioner), CreateContestSetUpResponseSchema);
  const starts = setUpStartsOf(answer).flatMap((start) => {
    const name = names.get(start.templateId);
    return name === undefined ? [] : [[name, start] as const];
  });
  return { typeOf: (contestType: ContestType) => expectDefined(answer.contestTypes.find((type) => type.contestType === contestType)), types: answer.contestTypes, starts };
}

/** Creates a contest of a setup on the event as Create contest sends it, with no game. */
function createOf({ league, commissioner }: League, names: ReadonlyMap<string, string>, { name, contestType, eventId }: { name: string; contestType: ContestType; eventId: string }) {
  const [templateId] = expectDefined([...names].find(([, setup]) => setup === name));
  return getApp().inject({
    method: 'POST',
    url: `/api/v1/leagues/${league.id}/contests/`,
    headers: commissioner.headers,
    payload: { name, contestType, templateId, sportEventIds: [eventId] },
  });
}

/** The roster preview of a contest type's test rules on the event, no pick tapped. */
function previewOf({ league, commissioner }: League, eventId: string, contestType: typeof ContestType.TIERED | typeof ContestType.BUDGET_PICK) {
  return getApp().inject({
    method: 'POST', url: `/api/v1/leagues/${league.id}/pick-preview/roster`, headers: commissioner.headers,
    payload: { sportEventId: eventId, rules: testRules(contestType), sportEventParticipantIds: [] },
  });
}

describe('what Set up is told of each contest type on a golf tournament', () => {
  const SETUPS: Setup[] = [
    { name: 'Other tiered', contestType: ContestType.TIERED },
    { name: 'Main tiered', contestType: ContestType.TIERED, isDefault: true },
    { name: 'Budget', contestType: ContestType.BUDGET_PICK, isDefault: true },
    { name: 'Draw', contestType: ContestType.RANDOM_DRAW },
  ];

  it('keeps a budget contest waiting with FIELD_NOT_PRICED while the field has no prices, as createContest refuses it with 409, and opens and previews it once it is priced', async () => {
    const prisma = getPrisma();
    const { event, field } = await seedEventWithField(4, { ownSportLeague: true });
    await seedTiers(event.id, field, 2);
    const names = await offerSetups(event, SETUPS);
    const league = await seedLeagueWithTeams(0);

    const budget = { name: 'Budget', contestType: ContestType.BUDGET_PICK, eventId: event.id };
    const unpriced = (await setUpOn(event.id, league, names)).typeOf(ContestType.BUDGET_PICK);
    expect(unpriced).toMatchObject({ setUpRefusal: ContestOpeningReason.FIELD_NOT_PRICED, previewRefusal: PickPreviewRefusal.FIELD_NOT_PRICED, presets: [] });
    const refused = await createOf(league, names, budget);
    expect([refused.statusCode, refused.json<{ error: { code: string } }>().error.code]).toEqual([409, 'CONTEST_EVENT_NOT_PRICED']);
    expect((await previewOf(league, event.id, ContestType.BUDGET_PICK)).statusCode).toBe(409);

    const tierSet = await tierSetSlot(prisma, event.id);
    await priceTierSetIn(prisma, tierSet.id);
    await valueByHand(prisma, tierSet, field.map((row, index) => ({ sportEventParticipantId: row.id, price: 9_000 - index * 100 })));

    const priced = (await setUpOn(event.id, league, names)).typeOf(ContestType.BUDGET_PICK);
    expect([priced.setUpRefusal, priced.previewRefusal, priced.presets.map((preset) => [preset.name, preset.isDefault])]).toEqual([null, null, [['Budget', true]]]);
    expect((await previewOf(league, event.id, ContestType.BUDGET_PICK)).statusCode).toBe(200);
    expect((await createOf(league, names, budget)).statusCode).toBe(201);
  });

  it('starts tiered from its default setup though another is listed first, a draw from its only one, gives the tiered setups the two tiers they pick from with the picks per tier allowed, and needs a game for none', async () => {
    const { event, field } = await seedEventWithField(5, { ownSportLeague: true });
    await seedTiers(event.id, field, 2);
    const names = await offerSetups(event, SETUPS);

    const setUp = await setUpOn(event.id, await seedLeagueWithTeams(0), names);

    expect(setUp.starts.filter(([, start]) => start.isDefault).map(([name]) => name).sort()).toEqual(['Draw', 'Main tiered']);
    // A preset is named and described by its template, the default first.
    expect(setUp.typeOf(ContestType.TIERED).presets.map((preset) => [preset.name, preset.description])).toEqual([['Main tiered', 'An offering-facts fixture.'], ['Other tiered', 'An offering-facts fixture.']]);
    const tierSet = { tierCount: 2, tieredRosterChoices: tieredRosterChoices([3, 2]) };
    expect(tierSet.tieredRosterChoices.map((choice) => choice.picksPerTier)).toEqual([1, 2]);
    expect(Object.fromEntries(setUp.starts.map(([name, start]) => [name, start.tierSet]))).toEqual({ 'Other tiered': tierSet, 'Main tiered': tierSet, Draw: null });
    expect(setUp.types.map((type) => type.needsGame)).toEqual([false, false, false]);
  });

  it('says why each contest type\'s picks cannot be previewed as the tournament gets ready: not released, then no field, then no tiers or prices, and never for a draw', async () => {
    const prisma = getPrisma();
    const { event } = await seedEventWithField(0, { ownSportLeague: true, status: SportEventStatus.DRAFT });
    const names = await offerSetups(event, SETUPS);
    const league = await seedLeagueWithTeams(0);
    const refusals = async () => Object.fromEntries((await setUpOn(event.id, league, names)).types.map((type) => [type.contestType, type.previewRefusal]));
    const roster = (refusal: PickPreviewRefusal | null) => ({ [ContestType.TIERED]: refusal, [ContestType.BUDGET_PICK]: refusal, [ContestType.RANDOM_DRAW]: PickPreviewRefusal.PICKS_DEALT });

    expect(await refusals()).toEqual(roster(PickPreviewRefusal.EVENT_NOT_RELEASED));
    await prisma.sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
    expect(await refusals()).toEqual(roster(PickPreviewRefusal.FIELD_NOT_LOADED));

    const golfer = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: event.sportLeagueId, name: 'First Golfer', participantType: 'INDIVIDUAL', status: 'ACTIVE' } });
    const row = await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: golfer.id } });
    expect(await refusals()).toEqual({ ...roster(PickPreviewRefusal.PICKS_NOT_TIERED), [ContestType.BUDGET_PICK]: PickPreviewRefusal.FIELD_NOT_PRICED });
    await seedTiers(event.id, [row], 2);
    expect(await refusals()).toEqual({ ...roster(PickPreviewRefusal.PICKS_NOT_TIERED), [ContestType.BUDGET_PICK]: PickPreviewRefusal.FIELD_NOT_PRICED });
    await seedTiers(event.id, [row], 1);
    expect(await refusals()).toEqual({ ...roster(null), [ContestType.BUDGET_PICK]: PickPreviewRefusal.FIELD_NOT_PRICED });
    expect((await previewOf(league, event.id, ContestType.TIERED)).statusCode).toBe(200);
  });
});

describe('what Set up is told of each contest type on a football week', () => {
  it('needs a game chosen for squares alone, as createContest refuses squares without one, previews no boxes, previews the pick\'em, and gives the tiered setup the week\'s tiers of teams', async () => {
    const prisma = getPrisma();
    const { event } = await seedFootballWeek({ games: 2, startDate: new Date(Date.now() + 30 * DAY), status: SportEventStatus.SCHEDULED });
    await seedTiers(event.id, await prisma.sportEventParticipant.findMany({ where: { sportEventId: event.id }, orderBy: { id: 'asc' }, select: { id: true } }), 2);
    const names = await offerSetups(event, [
      { name: 'Squares', contestType: ContestType.SQUARES, scoring: SQUARES_SCORING },
      { name: 'Pick’em', contestType: ContestType.PICK_EM, scoring: PICK_EM_SCORING },
      { name: 'Tiered teams', contestType: ContestType.TIERED },
      { name: 'Budget teams', contestType: ContestType.BUDGET_PICK },
    ]);
    const league = await seedLeagueWithTeams(0);

    const setUp = await setUpOn(event.id, league, names);

    const ours = new Map(setUp.types.map((type) => [type.contestType, [type.needsGame, type.previewRefusal, type.setUpRefusal]]));
    expect(ours.get(ContestType.SQUARES)).toEqual([true, PickPreviewRefusal.BOXES_CLAIMED, null]);
    expect(ours.get(ContestType.PICK_EM)).toEqual([false, null, null]);
    expect(ours.get(ContestType.TIERED)).toEqual([false, null, null]);
    expect(ours.get(ContestType.BUDGET_PICK)).toEqual([false, PickPreviewRefusal.FIELD_NOT_PRICED, ContestOpeningReason.FIELD_NOT_PRICED]);
    expect(Object.fromEntries(setUp.starts.map(([name, start]) => [name, [start.isDefault, start.tierSet?.tierCount ?? null]]))).toEqual({
      Squares: [true, null],
      'Pick’em': [true, null],
      'Tiered teams': [true, 2],
    });
    // What the rules sentence says of the games comes from the week's own slot definition (#4623).
    const { seasonSlot: { definition } } = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { seasonSlot: { select: { definition: true } } } });
    const games = { canEndTied: definition.canEndTied, periods: { unit: definition.periodUnit, count: definition.periodCount } };
    expect(setUp.starts.map(([, start]) => start.games)).toEqual(setUp.starts.map(() => games));
    const refused = await createOf(league, names, { name: 'Squares', contestType: ContestType.SQUARES, eventId: event.id });
    expect([refused.statusCode, refused.json<{ error: { code: string } }>().error.code]).toEqual([422, 'CONTEST_SQUARES_GAME_REQUIRED']);
  });
});
