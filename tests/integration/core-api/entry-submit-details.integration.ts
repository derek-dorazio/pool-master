/**
 * #4313 — a submit takes the entry's name and tiebreaker in the same call, and a save of game picks
 * takes the name: everything a call carries is saved, or nothing is. The same cases run for every
 * kind of entry that is submitted, through the real routes against real Postgres, as the rollback
 * is the database's.
 */
import {
  ContestEntryStatus,
  ContestStatus,
  ContestType,
  PickEmMode,
  SportEventStatus,
  TiebreakerKind,
  StartPrecision,
  storedContestRules,
  type ContestRules,
  type ContestScoring,
} from '@poolmaster/shared/domain';
import { refusedFieldOf } from '@poolmaster/contract/error-details';
import { zSaveGamePicksRequest, zSubmitContestEntryRequest, zUpdateContestEntryRequest } from '@poolmaster/contract/sdk/schemas';
import { GamePicksResponseSchema, SelectionStateResponseSchema, type ErrorEnvelope } from '@poolmaster/shared/dto';
import { RequestQueryUsage } from '../../../packages/core-api/src/core/request-query-usage';
import { expectDefined } from '../../support/expect-defined';
import {
  authHeaders,
  cleanupTestData,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders,
} from '../helpers';
import { DAY, okBody, seedEventWithField, seedFootballWeek, seedLeagueWithTeams, seedTiers } from '../list-route-seeds';
import { applySlotTiebreakerRule } from '../slot-tiebreakers';
import { homePicks, seedSeasonOfTwoWeeks } from '../season-of-two-weeks';
import { contestOnEvents, contestTemplateId, entrySlotIdsOfRow, entrySlotsCreate } from '../../support/contest-rows';
import { CORRECT_PICK_SCORING, DOUBLING_KNOCKOUT_SCORING, PICK_EM_SCORING, TEST_SCORING, newScoringConfigurationId, scoringConfigurationIdWithTiebreaker } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { priceTierSetIn } from '../../support/budget-pricing';
import { tierSetSlot, valueByHand } from '../../support/event-tier-sets';
import { passSlotKickoffs } from '../../support/clock-passes';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

type PredictionType = typeof ContestType.BRACKET | typeof ContestType.PICK_EM | typeof ContestType.SURVIVOR;
type RosterType = typeof ContestType.TIERED | typeof ContestType.BUDGET_PICK;

const RULES: Record<PredictionType | RosterType, ContestRules> = {
  [ContestType.BRACKET]: { contestType: ContestType.BRACKET },
  [ContestType.PICK_EM]: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null },
  [ContestType.SURVIVOR]: storedContestRules({ contestType: ContestType.SURVIVOR }),
  [ContestType.TIERED]: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 },
  [ContestType.BUDGET_PICK]: { contestType: ContestType.BUDGET_PICK, rosterSize: 3, countedScores: 2 },
};

const SCORING: Record<PredictionType | RosterType, ContestScoring> = {
  [ContestType.BRACKET]: DOUBLING_KNOCKOUT_SCORING,
  [ContestType.PICK_EM]: PICK_EM_SCORING,
  [ContestType.SURVIVOR]: CORRECT_PICK_SCORING,
  [ContestType.TIERED]: TEST_SCORING,
  [ContestType.BUDGET_PICK]: TEST_SCORING,
};

const PREDICTION_TYPES = [ContestType.BRACKET, ContestType.PICK_EM, ContestType.SURVIVOR] as const;
const ROSTER_TYPES = [ContestType.TIERED, ContestType.BUDGET_PICK] as const;
const EVERY_TYPE = [...PREDICTION_TYPES, ...ROSTER_TYPES];
/** A survivor contest has no tiebreaker, so its entry carries only a name. */
const TIEBREAKER_TYPES = [ContestType.BRACKET, ContestType.PICK_EM, ...ROSTER_TYPES];
const TIEBREAKER_PREDICTION_TYPES = [ContestType.BRACKET, ContestType.PICK_EM] as const;
const takesTiebreaker = (contestType: PredictionType | RosterType) => contestType !== ContestType.SURVIVOR;
/** This guess where the contest type has a tiebreaker, else none. */
const guessFor = (contestType: PredictionType | RosterType, tiebreakerValue: number) => (takesTiebreaker(contestType) ? { tiebreakerValue } : {});
const guessStored = (contestType: PredictionType | RosterType, tiebreakerValue: number) => (takesTiebreaker(contestType) ? tiebreakerValue : null);

/** The range the seeded tiebreaker takes, and a guess past its end. */
const RANGE = { min: 0, max: 200 };
const OUT_OF_RANGE = 201;

const isRoster = (contestType: PredictionType | RosterType): contestType is RosterType => (ROSTER_TYPES as readonly string[]).includes(contestType);

/** An upcoming week of two games, or for a bracket the two semifinals and the final they feed. */
async function predictionPicks(contestType: PredictionType) {
  const week = await seedFootballWeek({
    games: 2,
    startDate: new Date(Date.now() + 30 * DAY),
    status: SportEventStatus.SCHEDULED,
    ...(contestType === ContestType.BRACKET && { rounds: 2, final: true }),
  });
  if (week.final !== null) {
    // The championship is dated as the feed dates it, so it is the bracket's tiebreaker game.
    await getPrisma().sportEventRoundMatch.update({
      where: { id: week.final.id },
      data: { scheduledDate: new Date(week.event.startDate.getTime() + 7 * DAY), scheduledDatePrecision: StartPrecision.DATE_TIME },
    });
    await applySlotTiebreakerRule(week.event.id);
  }
  const home = homePicks(contestType === ContestType.SURVIVOR ? week.games.slice(0, 1) : week.games);
  const champion = week.final === null ? [] : [{ ...expectDefined(home[0]), sportEventRoundMatchId: week.final.id }];
  return { event: week.event, picks: [...home, ...champion] };
}

/** An upcoming golf event whose golfers are a full lineup: two, one in each tier, or three priced, as the contest type picks. */
async function rosterField(contestType: RosterType) {
  const prisma = getPrisma();
  const { event, field } = await seedEventWithField(contestType === ContestType.TIERED ? 2 : 3);
  if (contestType === ContestType.TIERED) {
    await seedTiers(event.id, field, 2);
  } else {
    const slot = await tierSetSlot(prisma, event.id);
    await priceTierSetIn(prisma, slot.id);
    await valueByHand(prisma, slot, field.map((row) => ({ sportEventParticipantId: row.id, price: 10_000 })));
  }
  return { event, field };
}

/**
 * An OPEN contest of the type, with the tiebreaker its type takes unless `tiebreaker` is false, and two entries of
 * one team: the first complete, in DRAFT and with no tiebreaker given, and "Taken" beside it.
 */
async function seedCompleteDraft(contestType: PredictionType | RosterType, { tiebreaker = true } = {}) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(1);
  const squad = expectDefined(seeded.squads[0]);
  const owner = await prisma.user.findUniqueOrThrow({ where: { id: squad.createdBy } });
  const roster = isRoster(contestType) ? await rosterField(contestType) : null;
  const prediction = isRoster(contestType) ? null : await predictionPicks(contestType);
  const event = expectDefined(roster?.event ?? prediction?.event);
  const contest = await prisma.contest.create({
    data: { leagueId: seeded.league.id, ...(await contestOnEvents(prisma, [event.id])), name: `Submit ${seeded.suffix}`, status: ContestStatus.OPEN, contestType },
  });
  await prisma.contestConfiguration.create({
    data: {
      contestId: contest.id,
      templateId: await contestTemplateId(prisma, contest.id),
      scoringConfigurationId: tiebreaker && takesTiebreaker(contestType)
        ? await scoringConfigurationIdWithTiebreaker(prisma, { kind: TiebreakerKind.GAME_TOTAL_POINTS, ...RANGE }, SCORING[contestType])
        : await newScoringConfigurationId(prisma, SCORING[contestType]),
      rulesConfigurationId: await newRulesConfigurationId(prisma, RULES[contestType]),
    },
  });
  const entry = await prisma.contestEntry.create({
    data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: 'First', slots: await entrySlotsCreate(prisma, contest.id) },
  });
  await prisma.contestEntry.create({
    data: { contestId: contest.id, squadId: squad.id, entryNumber: 2, name: 'Taken', slots: await entrySlotsCreate(prisma, contest.id) },
  });
  const [entrySlotId] = await entrySlotIdsOfRow(prisma, contest.id);
  const slotUrl = `/api/v1/selections/${contest.id}/entries/${entry.id}/slots/${entrySlotId}`;
  const headers = authHeaders(owner.id, owner.email);
  const save = async (payload: Record<string, unknown>) => getApp().inject({ method: 'PUT', url: `${slotUrl}/game-picks`, headers, payload });
  if (roster !== null) {
    await prisma.contestEntryPick.createMany({ data: roster.field.map((row, index) => ({ entryId: entry.id, sportEventParticipantId: row.id, lineupSlot: index + 1 })) });
  } else {
    okBody(await save({ picks: expectDefined(prediction).picks }), GamePicksResponseSchema);
  }
  const submitUrl = roster === null ? `${slotUrl}/game-picks/submit` : `${slotUrl}/submit`;
  /** The submit, with what it carries; with nothing, no body at all. */
  const submit = async (payload?: Record<string, unknown>) => getApp().inject({
    method: 'POST',
    url: submitUrl,
    headers: payload === undefined ? withoutJsonBodyHeaders(headers) : headers,
    ...(payload !== undefined && { payload }),
  });
  /** What is stored of the entry: its name, its status and its tiebreaker. */
  const stored = async () => {
    const row = await prisma.contestEntry.findUniqueOrThrow({ where: { id: entry.id }, select: { name: true, slots: { select: { status: true, tiebreakerValue: true } } } });
    return { name: row.name, ...expectDefined(row.slots[0]) };
  };
  const giveTiebreaker = async (tiebreakerValue: number) => {
    if (!takesTiebreaker(contestType)) return;
    await prisma.contestEntrySlot.updateMany({ where: { contestEntryId: entry.id }, data: { tiebreakerValue } });
  };
  /** The entry's own edit, which spells the name `name`. */
  const edit = async (payload: Record<string, unknown>) => getApp().inject({ method: 'PATCH', url: `/api/v1/contests/${contest.id}/entries/${entry.id}`, headers, payload });
  return { edit, entry, submit, save, stored, giveTiebreaker };
}

/** A refusal's status and code, and the request field it is about where it names one, read as the web app reads it (#4312). */
const refusal = (answer: Awaited<ReturnType<Awaited<ReturnType<typeof seedCompleteDraft>>['submit']>>) => {
  const { error } = answer.json<Partial<ErrorEnvelope>>();
  const field = refusedFieldOf(error);
  return [answer.statusCode, error?.code, ...(field === undefined ? [] : [field])];
};

describe('a submit that carries the entry\'s name and tiebreaker saves all of it or none (#4313)', () => {
  it.each(EVERY_TYPE)('submits a %s entry with the name and tiebreaker it carries, and answers with both', async (contestType) => {
    const { entry, submit, stored } = await seedCompleteDraft(contestType);

    const response = await submit({ entryName: '  Sunday Charge ', ...guessFor(contestType, 41) });

    if (isRoster(contestType)) {
      const room = okBody(response, SelectionStateResponseSchema);
      expect(room.entries.find((row) => row.id === entry.id)).toMatchObject({ name: 'Sunday Charge', status: ContestEntryStatus.SUBMITTED });
    } else {
      expect(okBody(response, GamePicksResponseSchema)).toMatchObject({ entryName: 'Sunday Charge', tiebreakerValue: guessStored(contestType, 41), status: ContestEntryStatus.SUBMITTED });
    }
    expect(await stored()).toEqual({ name: 'Sunday Charge', status: ContestEntryStatus.SUBMITTED, tiebreakerValue: guessStored(contestType, 41) });
  });

  it.each(TIEBREAKER_PREDICTION_TYPES)('keeps a first %s submit that carries both within the query budget of its route', async (contestType) => {
    const { submit } = await seedCompleteDraft(contestType);
    // The budget check asks each finished request's usage whether it went over: the asked one is the submit's.
    const asked = jest.spyOn(RequestQueryUsage.prototype, 'overBudget', 'get');
    try {
      expect((await submit({ entryName: 'Sunday Charge', tiebreakerValue: 41 })).statusCode).toBe(200);
      expect(asked).toHaveLastReturnedWith(false);
    } finally {
      asked.mockRestore();
    }
  });

  it.each(EVERY_TYPE)('refuses a %s submit whose name another of the team\'s entries has, leaving the entry in draft with its old name and tiebreaker', async (contestType) => {
    const { submit, stored, giveTiebreaker } = await seedCompleteDraft(contestType);
    await giveTiebreaker(20);

    expect(refusal(await submit({ entryName: 'taken', ...guessFor(contestType, 41) }))).toEqual([409, 'CONTEST_ENTRY_NAME_DUPLICATE', 'entryName']);
    expect(await stored()).toEqual({ name: 'First', status: ContestEntryStatus.DRAFT, tiebreakerValue: guessStored(contestType, 20) });
  });

  it.each(TIEBREAKER_TYPES)('refuses a %s submit whose tiebreaker is out of range, leaving the entry in draft with its old name and tiebreaker', async (contestType) => {
    const { submit, stored, giveTiebreaker } = await seedCompleteDraft(contestType);
    await giveTiebreaker(20);

    expect(refusal(await submit({ entryName: 'Sunday Charge', tiebreakerValue: OUT_OF_RANGE }))).toEqual([422, 'CONTEST_TIEBREAKER_OUT_OF_RANGE', 'tiebreakerValue']);
    expect(await stored()).toEqual({ name: 'First', status: ContestEntryStatus.DRAFT, tiebreakerValue: guessStored(contestType, 20) });
  });

  it.each(EVERY_TYPE)('submits a %s entry with no body, keeping its name and the tiebreaker saved before', async (contestType) => {
    const { submit, stored, giveTiebreaker } = await seedCompleteDraft(contestType);
    await giveTiebreaker(20);

    expect((await submit()).statusCode).toBe(200);
    expect(await stored()).toEqual({ name: 'First', status: ContestEntryStatus.SUBMITTED, tiebreakerValue: guessStored(contestType, 20) });
  });

  it.each(EVERY_TYPE)('refuses a tiebreaker sent with a %s submit to a contest that has none, saving nothing', async (contestType) => {
    const { submit, stored } = await seedCompleteDraft(contestType, { tiebreaker: false });

    expect(refusal(await submit({ entryName: 'Sunday Charge', tiebreakerValue: 41 }))).toEqual([409, 'CONTEST_TIEBREAKER_NOT_TAKEN', 'tiebreakerValue']);
    expect(await stored()).toEqual({ name: 'First', status: ContestEntryStatus.DRAFT, tiebreakerValue: null });
  });

  it.each(EVERY_TYPE)('saves the name and tiebreaker a repeat submit of a submitted %s entry carries, leaving it submitted', async (contestType) => {
    const { submit, stored } = await seedCompleteDraft(contestType);
    expect((await submit(guessFor(contestType, 20))).statusCode).toBe(200);

    expect((await submit({ entryName: 'Sunday Charge', ...guessFor(contestType, 41) })).statusCode).toBe(200);
    expect(await stored()).toEqual({ name: 'Sunday Charge', status: ContestEntryStatus.SUBMITTED, tiebreakerValue: guessStored(contestType, 41) });
  });

  it.each(TIEBREAKER_TYPES)('refuses a complete %s submit that neither carries nor has a tiebreaker, saving nothing', async (contestType) => {
    const { submit, stored } = await seedCompleteDraft(contestType);

    expect(refusal(await submit({ entryName: 'Sunday Charge' }))).toEqual([409, 'CONTEST_TIEBREAKER_MISSING', 'tiebreakerValue']);
    expect(await stored()).toEqual({ name: 'First', status: ContestEntryStatus.DRAFT, tiebreakerValue: null });
  });

  it.each(TIEBREAKER_TYPES)('takes a null tiebreaker on a %s submit as none sent: refused with none saved, and the saved one kept', async (contestType) => {
    const { submit, stored, giveTiebreaker } = await seedCompleteDraft(contestType);

    expect(refusal(await submit({ tiebreakerValue: null }))).toEqual([409, 'CONTEST_TIEBREAKER_MISSING', 'tiebreakerValue']);
    await giveTiebreaker(20);
    expect((await submit({ tiebreakerValue: null })).statusCode).toBe(200);
    expect(await stored()).toEqual({ name: 'First', status: ContestEntryStatus.SUBMITTED, tiebreakerValue: 20 });
  });

  it.each(ROSTER_TYPES)('refuses an edit that clears a submitted %s entry\'s tiebreaker, so no entry counts without the guess its submit needed', async (contestType) => {
    const { edit, submit, stored } = await seedCompleteDraft(contestType);
    expect((await submit({ tiebreakerValue: 20 })).statusCode).toBe(200);

    expect(refusal(await edit({ tiebreakerValue: null }))).toEqual([409, 'CONTEST_TIEBREAKER_MISSING', 'tiebreakerValue']);
    expect(await stored()).toEqual({ name: 'First', status: ContestEntryStatus.SUBMITTED, tiebreakerValue: 20 });
  });

  it.each([ContestType.PICK_EM, ContestType.TIERED])('refuses a %s submit whose name is only spaces with 400, saving nothing', async (contestType) => {
    const { submit, stored } = await seedCompleteDraft(contestType);

    expect((await submit({ entryName: '   ', tiebreakerValue: 41 })).statusCode).toBe(400);
    expect(await stored()).toEqual({ name: 'First', status: ContestEntryStatus.DRAFT, tiebreakerValue: null });
  });
});

describe('a save of game picks that carries the entry\'s name saves all of it or none (#4313)', () => {
  it.each(PREDICTION_TYPES)('saves the name and tiebreaker of a submitted %s entry in one call, leaving it submitted', async (contestType) => {
    const { submit, save, stored } = await seedCompleteDraft(contestType);
    expect((await submit(guessFor(contestType, 20))).statusCode).toBe(200);

    expect(okBody(await save({ picks: [], entryName: 'Sunday Charge', ...guessFor(contestType, 41) }), GamePicksResponseSchema)).toMatchObject({ entryName: 'Sunday Charge', tiebreakerValue: guessStored(contestType, 41) });
    expect(await stored()).toEqual({ name: 'Sunday Charge', status: ContestEntryStatus.SUBMITTED, tiebreakerValue: guessStored(contestType, 41) });
  });

  it.each(PREDICTION_TYPES)('refuses a %s save whose name is taken, keeping the old tiebreaker', async (contestType) => {
    const { save, stored, giveTiebreaker } = await seedCompleteDraft(contestType);
    await giveTiebreaker(20);

    expect(refusal(await save({ picks: [], entryName: 'TAKEN', ...guessFor(contestType, 41) }))).toEqual([409, 'CONTEST_ENTRY_NAME_DUPLICATE', 'entryName']);
    expect(await stored()).toEqual({ name: 'First', status: ContestEntryStatus.DRAFT, tiebreakerValue: guessStored(contestType, 20) });
  });

  it.each(TIEBREAKER_PREDICTION_TYPES)('refuses a %s save whose tiebreaker is out of range, keeping the old name', async (contestType) => {
    const { save, stored } = await seedCompleteDraft(contestType);

    expect(refusal(await save({ picks: [], entryName: 'Sunday Charge', tiebreakerValue: OUT_OF_RANGE }))).toEqual([422, 'CONTEST_TIEBREAKER_OUT_OF_RANGE', 'tiebreakerValue']);
    expect(await stored()).toEqual({ name: 'First', status: ContestEntryStatus.DRAFT, tiebreakerValue: null });
  });
});

describe('a refusal of an entry\'s name or guess names the field as its request spells it (#4312)', () => {
  it('the entry edit names `name`, never `entryName`, for a taken name, and `tiebreakerValue` for a guess out of range', async () => {
    const { edit } = await seedCompleteDraft(ContestType.TIERED);

    expect(refusal(await edit({ name: 'taken' }))).toEqual([409, 'CONTEST_ENTRY_NAME_DUPLICATE', 'name']);
    expect(refusal(await edit({ tiebreakerValue: OUT_OF_RANGE }))).toEqual([422, 'CONTEST_TIEBREAKER_OUT_OF_RANGE', 'tiebreakerValue']);
  });

  it('the entry edit names `tiebreakerValue` for a guess on a contest with no tiebreaker', async () => {
    const { edit } = await seedCompleteDraft(ContestType.TIERED, { tiebreaker: false });

    expect(refusal(await edit({ tiebreakerValue: 41 }))).toEqual([409, 'CONTEST_TIEBREAKER_NOT_TAKEN', 'tiebreakerValue']);
  });

  it('publishes each field named as a property of every request that sends it', () => {
    for (const property of ['name', 'tiebreakerValue']) expect(zUpdateContestEntryRequest.shape).toHaveProperty(property);
    for (const property of ['entryName', 'tiebreakerValue']) {
      expect(zSubmitContestEntryRequest.shape).toHaveProperty(property);
      expect(zSaveGamePicksRequest.shape).toHaveProperty(property);
    }
  });
});

describe('a name sent once the contest\'s entries have closed, while a later week still takes picks (#4313)', () => {
  /** The second week of a season contest, its picks saved, after the first week has kicked off. */
  async function secondWeekOpen() {
    const { contest, entry, event, week2 } = await seedSeasonOfTwoWeeks();
    const prisma = getPrisma();
    const owner = await prisma.user.findUniqueOrThrow({ where: { id: week2.input.actorUserId } });
    const url = `/api/v1/selections/${contest.id}/entries/${entry.id}/slots/${week2.input.contestSeasonSlotId}/game-picks`;
    const headers = authHeaders(owner.id, owner.email);
    const save = async (payload: Record<string, unknown>) => getApp().inject({ method: 'PUT', url, headers, payload });
    const submit = async (payload: Record<string, unknown>) => getApp().inject({ method: 'POST', url: `${url}/submit`, headers, payload });
    expect((await save({ picks: homePicks(week2.games) })).statusCode).toBe(200);
    await passSlotKickoffs(prisma, event.id, expectDefined(contest.coveredSlots[0]).seasonSlotId);
    await prisma.contest.update({ where: { id: contest.id }, data: { status: ContestStatus.ACTIVE } });
    const stored = async () => prisma.contestEntry.findUniqueOrThrow({
      where: { id: entry.id },
      select: { name: true, slots: { where: { contestSeasonSlotId: week2.input.contestSeasonSlotId }, select: { status: true, tiebreakerValue: true } } },
    });
    return { entry, save, submit, stored };
  }

  it('refuses the whole submit with 409 CONTEST_ENTRY_LOCKED, then submits the same week with no name', async () => {
    const { entry, submit, stored } = await secondWeekOpen();

    expect(refusal(await submit({ entryName: 'Too Late', tiebreakerValue: 41 }))).toEqual([409, 'CONTEST_ENTRY_LOCKED']);
    expect(await stored()).toEqual({ name: entry.name, slots: [{ status: ContestEntryStatus.DRAFT, tiebreakerValue: null }] });

    expect((await submit({ tiebreakerValue: 41 })).statusCode).toBe(200);
    expect(await stored()).toEqual({ name: entry.name, slots: [{ status: ContestEntryStatus.SUBMITTED, tiebreakerValue: 41 }] });
  });

  it('refuses the whole save with 409 CONTEST_ENTRY_LOCKED, keeping the old tiebreaker', async () => {
    const { entry, save, stored } = await secondWeekOpen();

    expect(refusal(await save({ picks: [], entryName: 'Too Late', tiebreakerValue: 41 }))).toEqual([409, 'CONTEST_ENTRY_LOCKED']);
    expect(await stored()).toEqual({ name: entry.name, slots: [{ status: ContestEntryStatus.DRAFT, tiebreakerValue: null }] });
  });
});
