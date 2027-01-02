/**
 * The event fields' contract: the field rows, tier sets and valuations of the in-memory sport events
 * store, and the event reads that count them, the same cases against their Prisma adapters
 * (rules/testing-rules.md §2 *In-memory fakes*). A set is a team (FIELD) set, the only kind the
 * store keeps.
 */
import { CALCULATED_TIERS } from '../../support/calculated-writes';
import { samePriceForEverySize } from '../../support/budget-pricing';
import { randomUUID } from 'node:crypto';
import { PlatformTierProfileLastTier, SportEventParticipantStatus, TierSetKind, TierSpread, ValuationSource, type SlotOwnGroups, type SportEventTierSlot } from '@poolmaster/shared/domain';
import { ADMIN_FIELD_FACTS } from '../../support/fed-facts';
import { InMemorySportEvents } from '../../support/in-memory-sport-events';
import { setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { expectSameStatementCount } from '../query-scaling';
import { describeRepositoryContract } from '../repository-contract';
import { afterSportEventsWorlds, at, byText, ids, inMemorySportEvents, postgresSportEvents, type SeededLeague, type SportEventsWorld } from './sport-events-world';
import { OWN_TEAM_SET } from '../../../packages/core-api/src/modules/events/event-set-slot-reader';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await afterSportEventsWorlds();
  await teardownIntegrationTests();
});

/** The event's slots as its tier sets read them. */
async function tierSlotsOf(w: SportEventsWorld, sportEventId: string): Promise<SportEventTierSlot[]> {
  return (await w.setSlots.findTierSlots([sportEventId])).get(sportEventId) ?? [];
}

/** The event's tier-set slot. */
async function setSlotOf(w: SportEventsWorld, sportEventId: string): Promise<SportEventTierSlot> {
  const slot = (await tierSlotsOf(w, sportEventId)).find((each) => each.isTierSetSlot);
  if (!slot) throw new Error(`Sport event ${sportEventId} has no tier-set slot`);
  return slot;
}

/** The event's set's tiers T1..Tn, by their ids by key. */
async function tiersIn(w: SportEventsWorld, slotId: string, count: number): Promise<Map<string, string>> {
  await w.tiers.createMany(Array.from({ length: count }, (_, index) => ({ sportEventSlotId: slotId, tierKey: `T${String(index + 1)}`, tierNumber: index + 1 })));
  return new Map((await w.tiers.findBySlot(slotId, TierSetKind.FIELD)).map((tier) => [tier.tierKey, tier.id]));
}

/** An event with a field of the named participants, in the order named. Answers its id and each row's id by name. */
async function fieldOf(w: SportEventsWorld, league: SeededLeague, names: ReadonlyArray<string | { name: string; seedNumber?: number; status?: SportEventParticipantStatus }>, startsInDays = 5) {
  const event = await w.event(league, { startsAt: at(startsInDays) });
  const rows = new Map<string, string>();
  for (const each of names) {
    const { name, ...seed } = typeof each === 'string' ? { name: each } : each;
    rows.set(name, await w.enter(event, await w.participant(league.id, name), seed));
  }
  const rowOf = (name: string) => rows.get(name) ?? '';
  return { event, rowOf };
}

/** The budget a price build records on a slot. */
const SALARY_CAP = 50_000;

/** A hand placement: a tier and place, with no calculation's basis (#3287). */
const handPlace = (sportEventParticipantId: string, sportEventSlotTierId: string, tierOrderIndex: number) => ({ sportEventParticipantId, sportEventSlotTierId, tierOrderIndex });
/** The tiering calculation's placement, which may leave a row in no tier beyond a capped last tier. */
const tierPlace = (sportEventParticipantId: string, sportEventSlotTierId: string | null, tierOrderIndex: number, source: ValuationSource = ValuationSource.AUTO_ODDS) => ({ sportEventParticipantId, sportEventSlotTierId, tierOrderIndex, source });

/** The tiering calculation's write of `assignments` on the slot, under the league's tier profile. */
async function calculatedTiers(w: SportEventsWorld, league: { id: string }, slot: Parameters<SportEventsWorld['valuations']['assignSlotTiers']>[0]['slot'], assignments: ReturnType<typeof tierPlace>[]) {
  const platformTierProfileId = (await w.sportLeagues.findSettings(league.id))?.platformTierProfileId ?? '';
  await w.valuations.assignSlotTiers({ write: CALCULATED_TIERS, slot, tierSettings: { platformTierProfileId, spread: TierSpread.FIXED_SIZE }, assignments });
}

describeRepositoryContract<SportEventsWorld>(
  'Sport event fields',
  { postgres: postgresSportEvents, inMemory: () => inMemorySportEvents(new InMemorySportEvents()) },
  (world) => {
    describe('SportEventParticipantRepository.findById', () => {
      it('answers the field row by its id, and null for an id no row has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { rowOf } = await fieldOf(w, league, [{ name: 'Amy', seedNumber: 3 }]);
        expect((await w.field.findById(rowOf('Amy')))?.seedNumber).toBe(3);
        expect(await w.field.findById(randomUUID())).toBeNull();
      });
    });

    describe('SportEventParticipantRepository.findOnField', () => {
      it('answers the event\'s field row of the id, and null for another event\'s row and for an id no row has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, [{ name: 'Amy', seedNumber: 3 }, 'Bob']);
        const other = await fieldOf(w, league, ['Elsewhere'], 12);

        expect(await w.field.findOnField(event, rowOf('Amy'))).toMatchObject({ id: rowOf('Amy'), sportEventId: event, seedNumber: 3 });
        expect(await w.field.findOnField(event, other.rowOf('Elsewhere'))).toBeNull();
        expect(await w.field.findOnField(event, randomUUID())).toBeNull();
      });
    });

    describe('SportEventParticipantRepository.findFieldRowStatus', () => {
      it('answers the status of the event\'s field row of the id, and null for another event\'s row and for an id no row has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Amy', 'Bob']);
        const other = await fieldOf(w, league, ['Elsewhere'], 12);
        await w.field.updateMany({ enterableFacts: ADMIN_FIELD_FACTS, entries: [{ id: rowOf('Amy'), updates: { status: SportEventParticipantStatus.WITHDRAWN } }] });

        expect(await w.field.findFieldRowStatus(event, rowOf('Amy'))).toBe(SportEventParticipantStatus.WITHDRAWN);
        expect(await w.field.findFieldRowStatus(event, other.rowOf('Elsewhere'))).toBeNull();
        expect(await w.field.findFieldRowStatus(event, randomUUID())).toBeNull();
      });
    });

    describe('SportEventParticipantRepository.hasField', () => {
      it('answers true once the event has a field row, and false for one with none while another event has its own', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event } = await fieldOf(w, league, ['Amy']);
        const empty = await fieldOf(w, league, [], 12);

        expect(await w.field.hasField(event)).toBe(true);
        expect(await w.field.hasField(empty.event)).toBe(false);
      });
    });

    describe('SportEventParticipantRepository.findTeamRows', () => {
      it('answers each of the event\'s field rows with its status and seed, in no order, not another event\'s', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, [{ name: 'Amy', seedNumber: 3 }, { name: 'Bob', status: SportEventParticipantStatus.WITHDRAWN }]);
        await fieldOf(w, league, ['Elsewhere'], 12);

        const rows = new Map((await w.field.findTeamRows(event)).map((row) => [row.id, row]));
        expect(rows.size).toBe(2);
        expect(rows.get(rowOf('Amy'))).toMatchObject({ status: SportEventParticipantStatus.ACTIVE, seedNumber: 3 });
        expect(rows.get(rowOf('Bob'))).toMatchObject({ status: SportEventParticipantStatus.WITHDRAWN, seedNumber: null });
      });
    });

    describe('SportEventParticipantRepository.findBySportEvent', () => {
      it('answers the event\'s field by seed, rows with no seed last by name, not another event\'s', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Zed', { name: 'Seed Two', seedNumber: 2 }, 'Amy', { name: 'Seed One', seedNumber: 1 }]);
        await fieldOf(w, league, ['Elsewhere'], 12);
        expect(ids(await w.field.findBySportEvent(event))).toEqual(['Seed One', 'Seed Two', 'Amy', 'Zed'].map(rowOf));
      });
    });

    describe('SportEventParticipantRepository.findBySportEvents', () => {
      it('answers each event\'s field in event id order, each by seed then name', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await fieldOf(w, league, ['Zed', 'Amy']);
        const second = await fieldOf(w, league, ['Bob', { name: 'Cat', seedNumber: 1 }], 12);
        await fieldOf(w, league, ['Elsewhere'], 19);
        const [lower, higher] = [first, second].sort((left, right) => byText(left.event, right.event));
        const expected = [...(lower === first ? ['Amy', 'Zed'].map(first.rowOf) : ['Cat', 'Bob'].map(second.rowOf)), ...(higher === first ? ['Amy', 'Zed'].map(first.rowOf) : ['Cat', 'Bob'].map(second.rowOf))];
        expect(ids(await w.field.findBySportEvents([second.event, first.event]))).toEqual(expected);
        expect(await w.field.findBySportEvents([])).toEqual([]);
      });
    });

    describe('SportEventParticipantRepository.findFieldForEvent', () => {
      it('answers the event\'s field rows by seed then name, each with its participant, its valuation in the tier-set slot and whether it plays for the league', async () => {
        const w = world();
        const league = await w.sportLeague();
        const other = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5) });
        const amy = await w.enter(event, await w.participant(league.id, 'Amy'));
        const guest = await w.enter(event, await w.participant(other.id, 'Guest'), { seedNumber: 1 });
        await fieldOf(w, league, ['Elsewhere'], 12);
        const slot = await setSlotOf(w, event);
        await w.valuations.replaceSlotPrices({ source: ValuationSource.AUTO_ODDS, slot, salaryCap: SALARY_CAP, prices: samePriceForEverySize([{ sportEventParticipantId: amy, price: 9_000 }]) });
        const rows = await w.field.findFieldForEvent({ sportEventId: event, sportLeagueId: league.id, playsField: true }, (await w.setSlots.findContestSetSlots([event], OWN_TEAM_SET)).get(event)?.id);
        expect(rows.map((row) => ({ id: row.entry.id, name: row.participant.name, pricedBy: row.valuation?.priceAssignedSource ?? null, affiliated: row.affiliatedWithSportLeague }))).toEqual([
          { id: guest, name: 'Guest', pricedBy: null, affiliated: false },
          { id: amy, name: 'Amy', pricedBy: ValuationSource.AUTO_ODDS, affiliated: true },
        ]);
      });

    });

    describe('SportEventParticipantRepository.findSlotField', () => {
      it('answers the event\'s field valued in the Season slot named instead of the tier-set slot, and unvalued for a slot the event does not play', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5), laterSlotsAt: [at(12)] });
        const amy = await w.enter(event, await w.participant(league.id, 'Amy'));
        const [first, later] = await tierSlotsOf(w, event);
        await w.valuations.replaceSlotPrices({ source: ValuationSource.AUTO_ODDS, slot: first, salaryCap: SALARY_CAP, prices: samePriceForEverySize([{ sportEventParticipantId: amy, price: 5_000 }]) });
        await w.valuations.replaceSlotPrices({ source: ValuationSource.AUTO_ODDS, slot: later, salaryCap: SALARY_CAP, prices: samePriceForEverySize([{ sportEventParticipantId: amy, price: 7_000 }]) });
        const asked = { sportEventId: event, sportLeagueId: league.id, playsField: true };
        expect((await w.field.findSlotField(asked, later.seasonSlotId)).map((row) => [row.entry.id, row.valuation?.sportEventSlotId])).toEqual([[amy, later.id]]);
        expect((await w.field.findSlotField(asked, randomUUID())).map((row) => [row.entry.id, row.valuation])).toEqual([[amy, null]]);
      });
    });

    describe('SportEventParticipantRepository.findScoringFields', () => {
      it('answers the events\' rows as scoring reads them, event by event in the order asked, each by seed then name, and none for no event', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await fieldOf(w, league, ['Zed', { name: 'Amy', status: SportEventParticipantStatus.WITHDRAWN }, { name: 'Top', seedNumber: 1 }]);
        const second = await fieldOf(w, league, ['Bob'], 12);
        await fieldOf(w, league, ['Elsewhere'], 19);
        const rows = await w.field.findScoringFields([{ sportEventId: second.event, playsField: true }, { sportEventId: first.event, playsField: true }]);
        expect(rows.map((row) => [row.entry.id, row.participant.name, row.entry.seedNumber, row.entry.status, row.standing, row.fieldResults, row.holdsSeat])).toEqual([
          [second.rowOf('Bob'), 'Bob', undefined, SportEventParticipantStatus.ACTIVE, null, [], null],
          [first.rowOf('Top'), 'Top', 1, SportEventParticipantStatus.ACTIVE, null, [], null],
          [first.rowOf('Amy'), 'Amy', undefined, SportEventParticipantStatus.WITHDRAWN, null, [], null],
          [first.rowOf('Zed'), 'Zed', undefined, SportEventParticipantStatus.ACTIVE, null, [], null],
        ]);
        expect(await w.field.findScoringFields([])).toEqual([]);
      });
    });

    describe('SportEventParticipantRepository.findScoringPlayers', () => {
      it('answers none for an event whose field holds teams alone', async () => {
        const w = world();
        const { event } = await fieldOf(w, await w.sportLeague(), ['Amy']);
        expect(await w.field.findScoringPlayers(event)).toEqual([]);
      });
    });

    describe('SportEventParticipantRepository.findRoundProgress', () => {
      it('answers one entry for each of the event\'s rows with its status, none played before a round is, not another event\'s', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Amy', { name: 'Bob', status: SportEventParticipantStatus.WITHDRAWN }]);
        await fieldOf(w, league, ['Elsewhere'], 12);
        const rows = await w.field.findRoundProgress({ sportEventId: event, playsField: true });
        expect([...rows].sort((left, right) => byText(left.entry.id, right.entry.id))).toEqual([
          { entry: { id: rowOf('Amy'), status: SportEventParticipantStatus.ACTIVE }, standing: null, fieldResults: [] },
          { entry: { id: rowOf('Bob'), status: SportEventParticipantStatus.WITHDRAWN }, standing: null, fieldResults: [] },
        ].sort((left, right) => byText(left.entry.id, right.entry.id)));
      });
    });

    describe('SportEventParticipantRepository.findBracketTeams', () => {
      it('answers each event\'s teams in event id order, each by seed then name, with its seed and status, and none for no event', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await fieldOf(w, league, ['Zed', { name: 'Amy', seedNumber: 2, status: SportEventParticipantStatus.WITHDRAWN }]);
        const second = await fieldOf(w, league, ['Bob'], 12);
        await fieldOf(w, league, ['Elsewhere'], 19);
        const ofFirst = [['Amy', first.rowOf('Amy'), 2, SportEventParticipantStatus.WITHDRAWN], ['Zed', first.rowOf('Zed'), undefined, SportEventParticipantStatus.ACTIVE]];
        const ofSecond = [['Bob', second.rowOf('Bob'), undefined, SportEventParticipantStatus.ACTIVE]];
        const teams = await w.field.findBracketTeams([second.event, first.event]);
        expect(teams.map((team) => [team.name, team.id, team.seedNumber, team.status])).toEqual(byText(first.event, second.event) < 0 ? [...ofFirst, ...ofSecond] : [...ofSecond, ...ofFirst]);
        expect(await w.field.findBracketTeams([])).toEqual([]);
      });
    });

    describe('SportEventParticipantRepository.findFieldTeams', () => {
      it('answers who is on the event\'s field by name, one that is out of it included, and null for an unknown event', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, [{ name: 'Zed', seedNumber: 1 }, { name: 'Amy', status: SportEventParticipantStatus.ELIMINATED }]);
        await fieldOf(w, league, ['Elsewhere'], 12);
        expect((await w.field.findFieldTeams(event))?.map((team) => [team.id, team.participant.name])).toEqual([
          [rowOf('Amy'), 'Amy'],
          [rowOf('Zed'), 'Zed'],
        ]);
        expect(await w.field.findFieldTeams(randomUUID())).toBeNull();
      });
    });

    describe('SportEventParticipantRepository.findFieldsForEvents', () => {
      it('answers the events\' field rows event by event in the order asked, each by seed then name', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await fieldOf(w, league, ['Zed', 'Amy']);
        const second = await fieldOf(w, league, ['Bob'], 12);
        await fieldOf(w, league, ['Elsewhere'], 19);
        const rows = await w.field.findFieldsForEvents([{ sportEventId: second.event, sportLeagueId: league.id, playsField: true }, { sportEventId: first.event, sportLeagueId: league.id, playsField: true }], new Map());
        expect(rows.map((row) => row.entry.id)).toEqual([second.rowOf('Bob'), first.rowOf('Amy'), first.rowOf('Zed')]);
      });
    });

    describe('SportEventParticipantRepository.findFieldRow', () => {
      it('answers the event\'s field row by its id, and null for another event\'s row', async () => {
        const w = world();
        const league = await w.sportLeague();
        const mine = await fieldOf(w, league, ['Amy']);
        const theirs = await fieldOf(w, league, ['Bob'], 12);
        expect((await w.field.findFieldRow({ sportEventId: mine.event, sportLeagueId: league.id, playsField: true }, mine.rowOf('Amy'), undefined))?.participant.name).toBe('Amy');
        expect(await w.field.findFieldRow({ sportEventId: mine.event, sportLeagueId: league.id, playsField: true }, theirs.rowOf('Bob'), undefined)).toBeNull();
      });
    });

    describe('SportEventParticipantRepository.updateMany', () => {
      it('[leaves-others] writes each row\'s change and tier move (rewriteValuations, deleteFreeValuations), leaving a row not named as it was', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Amy', 'Bob', 'Cat']);
        const slot = await setSlotOf(w, event);
        const tiers = await tiersIn(w, slot.id, 2);
        await w.field.updateMany({ enterableFacts: ADMIN_FIELD_FACTS, entries: [
          { id: rowOf('Amy'), updates: { seedNumber: 4, status: SportEventParticipantStatus.WITHDRAWN } },
          { id: rowOf('Bob'), updates: { seedNumber: 4 }, valuation: { slot, tier: { sportEventSlotTierId: tiers.get('T2') ?? '', tierOrderIndex: 1 } } },
        ] });
        const byId = new Map((await w.field.findBySportEvent(event)).map((row) => [row.id, row]));
        expect([rowOf('Amy'), rowOf('Bob'), rowOf('Cat')].map((id) => ({ seed: byId.get(id)?.seedNumber, status: byId.get(id)?.status }))).toEqual([
          { seed: 4, status: SportEventParticipantStatus.WITHDRAWN },
          { seed: 4, status: SportEventParticipantStatus.ACTIVE },
          { seed: undefined, status: SportEventParticipantStatus.ACTIVE },
        ]);
        const valuations = await w.valuations.findBySlot(slot.id, TierSetKind.FIELD);
        expect(valuations.map((row) => ({ row: row.sportEventParticipantId, tier: row.sportEventSlotTierId, tierSource: row.tierAssignedSource })).sort((left, right) => byText(left.row, right.row)))
          .toEqual([
            // A hand value writes no source (#3287).
            { row: rowOf('Bob'), tier: tiers.get('T2'), tierSource: null },
          ]);
      });

      it('writes nothing when a row named does not exist', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Amy']);
        await expect(w.field.updateMany({ enterableFacts: ADMIN_FIELD_FACTS, entries: [{ id: rowOf('Amy'), updates: { seedNumber: 9 } }, { id: randomUUID(), updates: { seedNumber: 9 } }] })).rejects.toThrow();
        expect((await w.field.findBySportEvent(event)).map((row) => row.seedNumber)).toEqual([undefined]);
      });
    });

    describe('SportEventParticipantRepository.delete', () => {
      it('[leaves-others] deletes the field row with its valuations, leaving the event\'s other rows and theirs', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Amy', 'Bob']);
        const slot = await setSlotOf(w, event);
        await w.valuations.replaceSlotPrices({ source: ValuationSource.AUTO_ODDS, slot, salaryCap: SALARY_CAP, prices: samePriceForEverySize([rowOf('Amy'), rowOf('Bob')].map((id) => ({ sportEventParticipantId: id, price: 5_000 }))) });
        await w.field.delete(rowOf('Amy'));
        expect(ids(await w.field.findBySportEvent(event))).toEqual([rowOf('Bob')]);
        expect((await w.valuations.findBySlot(slot.id, TierSetKind.FIELD)).map((row) => row.sportEventParticipantId)).toEqual([rowOf('Bob')]);
      });
    });

    describe('SportEventParticipantRepository.deleteMany', () => {
      it('[leaves-others] deletes the field rows named with their valuations, leaving one not named', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Amy', 'Bob', 'Cat']);
        const slot = await setSlotOf(w, event);
        await w.valuations.replaceSlotPrices({ source: ValuationSource.AUTO_ODDS, slot, salaryCap: SALARY_CAP, prices: samePriceForEverySize(['Amy', 'Bob', 'Cat'].map((name) => ({ sportEventParticipantId: rowOf(name), price: 5_000 }))) });
        await w.field.deleteMany([rowOf('Amy'), rowOf('Cat')]);
        expect(ids(await w.field.findBySportEvent(event))).toEqual([rowOf('Bob')]);
        expect((await w.valuations.findBySlot(slot.id, TierSetKind.FIELD)).map((row) => row.sportEventParticipantId)).toEqual([rowOf('Bob')]);
      });
    });

    describe('SportEventContestReader.findPickedRowIds', () => {
      it('answers the field rows named that an entry picked, leaving out an unpicked one', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { rowOf } = await fieldOf(w, league, ['Amy', 'Bob']);
        await w.pick(rowOf('Amy'));
        expect(await w.contests.findPickedRowIds([rowOf('Amy'), rowOf('Bob')])).toEqual([rowOf('Amy')]);
        expect(await w.contests.findPickedRowIds([])).toEqual([]);
      });
    });

    describe('EventSetSlotReader.findTierSlots', () => {
      it('answers each event\'s slots in play order, the first its tier-set slot, and none for an event covering no slot', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5), laterSlotsAt: [at(12)] });
        const slots = await w.setSlots.findTierSlots([event, randomUUID()]);
        const [first, later] = slots.get(event) ?? [];
        expect([first.isTierSetSlot, later.isTierSetSlot, first.tierSettings, first.salaryCap]).toEqual([true, false, null, null]);
        expect([...slots.values()].map((list) => list.length)).toEqual([2, 0]);
      });

      it('answers a slot\'s set with the layout and salary cap it was built with', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5) });
        const slot = await setSlotOf(w, event);
        const platformTierProfileId = (await w.sportLeagues.findSettings(league.id))?.platformTierProfileId ?? '';
        await w.valuations.assignSlotTiers({ write: CALCULATED_TIERS, slot, tierSettings: { platformTierProfileId, spread: TierSpread.FIXED_SIZE }, assignments: [] });
        await w.valuations.replaceSlotPrices({ source: ValuationSource.AUTO_ODDS, slot, salaryCap: SALARY_CAP, prices: [] });
        const built = await setSlotOf(w, event);
        expect({ profile: built.tierSettings === null ? null : platformTierProfileId, salaryCap: built.salaryCap }).toEqual({ profile: platformTierProfileId, salaryCap: SALARY_CAP });
      });
    });

    describe('EventSetSlotReader.findSetSlotOfEach', () => {
      it('answers each ask with the slot its contest picks from and that slot\'s salary cap, an event of one slot and one of two alike, and undefined for an unknown event', async () => {
        const w = world();
        const league = await w.sportLeague();
        const [one, two] = [await w.event(league, { startsAt: at(5) }), await w.event(league, { startsAt: at(20), laterSlotsAt: [at(27)] })];
        for (const event of [one, two]) await w.valuations.replaceSlotPrices({ source: ValuationSource.AUTO_ODDS, slot: await setSlotOf(w, event), salaryCap: SALARY_CAP, prices: [] });
        const ask = (sportEventId: string) => ({ sportEventId, coveredSlotDefinitionIds: [], setKind: TierSetKind.FIELD });

        const chosen = await w.setSlots.findSetSlotOfEach([ask(two), ask(one), ask(randomUUID())]);

        const expected = async (event: string) => {
          const { id, sportEventId, seasonSlotId } = await setSlotOf(w, event);
          return { id, sportEventId, seasonSlotId, salaryCap: SALARY_CAP };
        };
        expect(chosen).toEqual([await expected(two), await expected(one), undefined]);
      });
    });

    describe('SportEventSlotTierRepository.findSetSlots', () => {
      it('answers each event\'s slots with their event\'s status and what each set was last tiered and priced with, null until it is, and none for an event covering no slot', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5), laterSlotsAt: [at(12)] });
        const slot = await setSlotOf(w, event);
        const platformTierProfileId = (await w.sportLeagues.findSettings(league.id))?.platformTierProfileId ?? '';
        const tierSettings = { platformTierProfileId, spread: TierSpread.FIXED_SIZE };
        await w.valuations.assignSlotTiers({ write: CALCULATED_TIERS, slot, tierSettings, assignments: [] });
        await w.valuations.replaceSlotPrices({ source: ValuationSource.AUTO_ODDS, slot, salaryCap: SALARY_CAP, prices: [] });
        const eventStatus = (await w.events.findRowById(event))?.status;
        const unknown = randomUUID();
        const slots = await w.tiers.findSetSlots([event, unknown]);
        const [first, later] = [slots.get(event)?.find((each) => each.id === slot.id), slots.get(event)?.find((each) => each.id !== slot.id)];
        expect(first).toEqual({ id: slot.id, sportEventId: event, seasonSlotId: slot.seasonSlotId, eventStatus, tierSettings, ownGroups: null, salaryCap: SALARY_CAP });
        expect([later?.eventStatus, later?.tierSettings, later?.salaryCap]).toEqual([eventStatus, null, null]);
        expect(slots.get(unknown)).toEqual([]);
      });
    });

    describe('SportEventSlotTierRepository.findSlotId', () => {
      it('answers the event\'s slot in the Season slot named, and null for a Season slot of another event and an unknown one', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5), laterSlotsAt: [at(12)] });
        const other = await w.event(league, { startsAt: at(19) });
        const [, later] = (await w.setSlots.findTierSlots([event])).get(event) ?? [];
        expect(await w.tiers.findSlotId(event, later.seasonSlotId)).toBe(later.id);
        expect(await w.tiers.findSlotId(other, later.seasonSlotId)).toBeNull();
        expect(await w.tiers.findSlotId(event, randomUUID())).toBeNull();
      });
    });

    describe('SportEventSlotTierRepository.findBySlot', () => {
      it('answers the slot\'s tiers by number, not another slot\'s', async () => {
        const w = world();
        const league = await w.sportLeague();
        const slot = await setSlotOf(w, await w.event(league, { startsAt: at(5) }));
        const other = await setSlotOf(w, await w.event(league, { startsAt: at(12) }));
        await w.tiers.createMany([{ sportEventSlotId: slot.id, tierKey: 'B', tierNumber: 2 }, { sportEventSlotId: slot.id, tierKey: 'A', tierNumber: 1 }, { sportEventSlotId: other.id, tierKey: 'A', tierNumber: 1 }]);
        expect((await w.tiers.findBySlot(slot.id, TierSetKind.FIELD)).map((tier) => tier.tierKey)).toEqual(['A', 'B']);
      });
    });

    describe('SportEventSlotTierRepository.findByKeys', () => {
      it('answers the slot\'s tiers of the keys named by number, leaving out a tier not named, another slot\'s and a key it has no tier for, and none for no keys', async () => {
        const w = world();
        const league = await w.sportLeague();
        const slot = await setSlotOf(w, await w.event(league, { startsAt: at(5) }));
        const other = await setSlotOf(w, await w.event(league, { startsAt: at(12) }));
        const tiers = await tiersIn(w, slot.id, 3);
        await tiersIn(w, other.id, 4);

        expect(ids(await w.tiers.findByKeys(slot.id, TierSetKind.FIELD, ['T3', 'T1', 'T4']))).toEqual([tiers.get('T1'), tiers.get('T3')]);
        expect(await w.tiers.findByKeys(slot.id, TierSetKind.FIELD, [])).toEqual([]);
      });
    });

    describe('SportEventSlotTierRepository.findBySlots', () => {
      it('answers the slots\' tiers slot by slot in the order asked, each by number, not a slot not asked about', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await setSlotOf(w, await w.event(league, { startsAt: at(5) }));
        const second = await setSlotOf(w, await w.event(league, { startsAt: at(12) }));
        const third = await setSlotOf(w, await w.event(league, { startsAt: at(19) }));
        for (const slot of [first, second, third]) await w.tiers.createMany([{ sportEventSlotId: slot.id, tierKey: 'T2', tierNumber: 2 }, { sportEventSlotId: slot.id, tierKey: 'T1', tierNumber: 1 }]);
        const names = new Map([[first.id, 'first'], [second.id, 'second'], [third.id, 'third']]);
        expect((await w.tiers.findBySlots([second.id, first.id], TierSetKind.FIELD)).map((tier) => `${names.get(tier.sportEventSlotId) ?? ''} ${tier.tierKey}`))
          .toEqual(['second T1', 'second T2', 'first T1', 'first T2']);
      });
    });

    describe('SportEventSlotTierRepository.replace', () => {
      const groupsOfFour = { tierSize: 4, lastTier: PlatformTierProfileLastTier.ALL_REMAINING };
      /** As the service calls it: with the tiers the slot has, read first. */
      const replaceTiers = async (w: SportEventsWorld, slotId: string, tiers: Parameters<SportEventsWorld['tiers']['replace']>[1]['tiers'], ownGroups: SlotOwnGroups | null) =>
        w.tiers.replace(slotId, { existing: await w.tiers.findBySlot(slotId, TierSetKind.FIELD), tiers, ownGroups });

      it('keeps the slot\'s own tier size and last-tier rule as given, a cap only with a capped last tier, and keeps none when given none (#3289)', async () => {
        const w = world();
        const event = await w.event(await w.sportLeague(), { startsAt: at(5) });
        const slot = await setSlotOf(w, event);
        const capped = { tierSize: 3, lastTier: PlatformTierProfileLastTier.CAPPED, lastTierMax: 6 };
        const kept = [];
        for (const groups of [capped, groupsOfFour, null]) {
          await replaceTiers(w, slot.id, [{ tierKey: 'T1', tierNumber: 1 }], groups);
          kept.push((await setSlotOf(w, event)).ownGroups);
        }
        expect(kept).toEqual([capped, groupsOfFour, null]);
      });

      it('keeps a tier by its key, renumbers, adds and removes tiers, and leaves a removed tier\'s rows in no tier (#3287)', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Amy', 'Bob']);
        const slot = await setSlotOf(w, event);
        const before = await tiersIn(w, slot.id, 3);
        await w.valuations.assignTiers(slot, [handPlace(rowOf('Amy'), before.get('T3') ?? '', 1), handPlace(rowOf('Bob'), before.get('T1') ?? '', 1)]);
        await replaceTiers(w, slot.id, [{ tierKey: 'T1', tierNumber: 2 }, { tierKey: 'NEW', tierNumber: 1 }], null);
        const after = await w.tiers.findBySlot(slot.id, TierSetKind.FIELD);
        expect(after.map((tier) => [tier.tierKey, tier.tierNumber])).toEqual([['NEW', 1], ['T1', 2]]);
        expect(after.find((tier) => tier.tierKey === 'T1')?.id).toBe(before.get('T1'));
        const placed = new Map((await w.valuations.findBySlot(slot.id, TierSetKind.FIELD)).map((row) => [row.sportEventParticipantId, row]));
        expect([rowOf('Amy'), rowOf('Bob')].map((id) => ({ tier: placed.get(id)?.sportEventSlotTierId, order: placed.get(id)?.tierOrderIndex }))).toEqual([
          { tier: null, order: null },
          { tier: before.get('T1'), order: 1 },
        ]);
      });

      it('[leaves-others] replaces only its own slot\'s tiers, leaving another event\'s tiers and the rows placed in them', async () => {
        const w = world();
        const league = await w.sportLeague();
        const mine = await fieldOf(w, league, ['Amy']);
        const other = await fieldOf(w, league, ['Bob'], 12);
        const slot = await setSlotOf(w, mine.event);
        const otherSlot = await setSlotOf(w, other.event);
        await tiersIn(w, slot.id, 2);
        const otherTiers = await tiersIn(w, otherSlot.id, 2);
        await w.valuations.assignTiers(otherSlot, [handPlace(other.rowOf('Bob'), otherTiers.get('T2') ?? '', 1)]);
        await replaceTiers(w, slot.id, [{ tierKey: 'NEW', tierNumber: 1 }], groupsOfFour);
        expect((await w.tiers.findBySlot(otherSlot.id, TierSetKind.FIELD)).map((tier) => [tier.tierKey, tier.tierNumber, tier.id])).toEqual([['T1', 1, otherTiers.get('T1')], ['T2', 2, otherTiers.get('T2')]]);
        expect((await w.valuations.findBySlot(otherSlot.id, TierSetKind.FIELD)).map((row) => [row.sportEventParticipantId, row.sportEventSlotTierId, row.tierOrderIndex])).toEqual([[other.rowOf('Bob'), otherTiers.get('T2'), 1]]);
        expect([(await setSlotOf(w, mine.event)).ownGroups, (await setSlotOf(w, other.event)).ownGroups]).toEqual([groupsOfFour, null]);
      });

      it('leaves a removed tier\'s rows in no tier and with no tier source when no tier is named', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Amy']);
        const slot = await setSlotOf(w, event);
        const before = await tiersIn(w, slot.id, 2);
        await w.valuations.assignTiers(slot, [handPlace(rowOf('Amy'), before.get('T2') ?? '', 1)]);
        await replaceTiers(w, slot.id, [{ tierKey: 'T1', tierNumber: 1 }], null);
        const [row] = await w.valuations.findBySlot(slot.id, TierSetKind.FIELD);
        expect({ tier: row.sportEventSlotTierId, order: row.tierOrderIndex, source: row.tierAssignedSource }).toEqual({ tier: null, order: null, source: null });
      });
    });

    describe('SportEventSlotTierRepository.countValuations', () => {
      it('counts the rows placed in each tier of the slots asked about, leaving out an empty tier and another slot', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Amy', 'Bob', 'Cat']);
        const other = await fieldOf(w, league, ['Elsewhere'], 12);
        const slot = await setSlotOf(w, event);
        const otherSlot = await setSlotOf(w, other.event);
        const tiers = await tiersIn(w, slot.id, 3);
        const otherTiers = await tiersIn(w, otherSlot.id, 1);
        await w.valuations.assignTiers(slot, [handPlace(rowOf('Amy'), tiers.get('T1') ?? '', 1), handPlace(rowOf('Bob'), tiers.get('T1') ?? '', 2), handPlace(rowOf('Cat'), tiers.get('T2') ?? '', 1)]);
        await w.valuations.assignTiers(otherSlot, [handPlace(other.rowOf('Elsewhere'), otherTiers.get('T1') ?? '', 1)]);
        const counts = await w.tiers.countValuations([slot.id], [TierSetKind.FIELD]);
        expect(counts.map(({ sportEventSlotTierId, count, setKind }) => ({ sportEventSlotTierId, count, setKind })).sort((left, right) => byText(left.sportEventSlotTierId, right.sportEventSlotTierId)))
          .toEqual([{ sportEventSlotTierId: tiers.get('T1'), count: 2, setKind: TierSetKind.FIELD }, { sportEventSlotTierId: tiers.get('T2'), count: 1, setKind: TierSetKind.FIELD }].sort((left, right) => byText(left.sportEventSlotTierId ?? '', right.sportEventSlotTierId ?? '')));
      });
    });

    describe('SportEventSlotParticipantValuationRepository.findBySlot', () => {
      it('answers the slot\'s valuations by tier number then order in the tier, rows in no tier last, not another slot\'s', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Amy', 'Bob', 'Cat', 'Dan']);
        const other = await fieldOf(w, league, ['Elsewhere'], 12);
        const slot = await setSlotOf(w, event);
        const otherSlot = await setSlotOf(w, other.event);
        const tiers = await tiersIn(w, slot.id, 2);
        await calculatedTiers(w, league, slot, [
          tierPlace(rowOf('Amy'), null, 9),
          tierPlace(rowOf('Bob'), tiers.get('T2') ?? '', 1),
          tierPlace(rowOf('Cat'), tiers.get('T1') ?? '', 2),
          tierPlace(rowOf('Dan'), tiers.get('T1') ?? '', 1),
        ]);
        await calculatedTiers(w, league, otherSlot, [tierPlace(other.rowOf('Elsewhere'), null, 1)]);
        expect((await w.valuations.findBySlot(slot.id, TierSetKind.FIELD)).map((row) => row.sportEventParticipantId)).toEqual(['Dan', 'Cat', 'Bob', 'Amy'].map(rowOf));
      });
    });

    describe('SportEventSlotParticipantValuationRepository.findLastPlaces', () => {
      it('answers the highest place held in each tier named by a row not excepted, leaving out a tier only excepted rows are in and a tier not named, and none for no tiers', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Amy', 'Bob', 'Cat', 'Dan', 'Eve']);
        const slot = await setSlotOf(w, event);
        const tiers = await tiersIn(w, slot.id, 3);
        const tier = (key: string) => tiers.get(key) ?? '';
        await w.valuations.assignTiers(slot, [
          handPlace(rowOf('Amy'), tier('T1'), 1), handPlace(rowOf('Bob'), tier('T1'), 2), handPlace(rowOf('Cat'), tier('T1'), 3),
          handPlace(rowOf('Dan'), tier('T2'), 1), handPlace(rowOf('Eve'), tier('T3'), 7),
        ]);

        expect(await w.valuations.findLastPlaces([tier('T1'), tier('T2')], [rowOf('Cat'), rowOf('Dan')])).toEqual(new Map([[tier('T1'), 2]]));
        expect(await w.valuations.findLastPlaces([tier('T1'), tier('T2')], [])).toEqual(new Map([[tier('T1'), 3], [tier('T2'), 1]]));
        expect(await w.valuations.findLastPlaces([], [rowOf('Amy')])).toEqual(new Map());
      });
    });

    describe('SportEventSlotParticipantValuationRepository.findOfRows', () => {
      it('answers the slot\'s valuation of each row named with its tier\'s key, null for one in no tier, leaving out a row not named, a row with none and another slot\'s, and none for no rows', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Amy', 'Bob', 'Cat', 'Unvalued']);
        const other = await fieldOf(w, league, ['Elsewhere'], 12);
        const slot = await setSlotOf(w, event);
        const otherSlot = await setSlotOf(w, other.event);
        const tiers = await tiersIn(w, slot.id, 2);
        await w.valuations.assignTiers(slot, [handPlace(rowOf('Amy'), tiers.get('T2') ?? '', 1), handPlace(rowOf('Cat'), tiers.get('T1') ?? '', 1)]);
        await w.valuations.replaceSlotPrices({ source: ValuationSource.AUTO_ODDS, slot, salaryCap: SALARY_CAP, prices: samePriceForEverySize([{ sportEventParticipantId: rowOf('Bob'), price: 4_000 }]) });
        await w.valuations.replaceSlotPrices({ source: ValuationSource.AUTO_ODDS, slot: otherSlot, salaryCap: SALARY_CAP, prices: samePriceForEverySize([{ sportEventParticipantId: other.rowOf('Elsewhere'), price: 5_000 }]) });
        const idOf = new Map((await w.valuations.findBySlot(slot.id, TierSetKind.FIELD)).map((row) => [row.sportEventParticipantId, row.id]));

        const found = await w.valuations.findOfRows(slot.id, TierSetKind.FIELD, [rowOf('Amy'), rowOf('Bob'), rowOf('Unvalued'), other.rowOf('Elsewhere')]);

        expect(found).toHaveLength(2);
        expect(found).toEqual(expect.arrayContaining([
          { id: idOf.get(rowOf('Amy')), sportEventParticipantId: rowOf('Amy'), tierKey: 'T2' },
          { id: idOf.get(rowOf('Bob')), sportEventParticipantId: rowOf('Bob'), tierKey: null },
        ]));
        expect(await w.valuations.findOfRows(slot.id, TierSetKind.FIELD, [])).toEqual([]);
      });
    });

    describe('SportEventSlotParticipantValuationRepository.findPickValuesOfRows', () => {
      it('answers the tier number each named row holds and its price for the number of picks asked, no price for no number, in the slot\'s set, leaving out a row not named, a row with none and another slot\'s, and none for no rows', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Amy', 'Bob', 'Cat', 'Unvalued']);
        const other = await fieldOf(w, league, ['Elsewhere'], 12);
        const [slot, otherSlot] = [await setSlotOf(w, event), await setSlotOf(w, other.event)];
        const tiers = await tiersIn(w, slot.id, 2);
        await w.valuations.assignTiers(slot, [handPlace(rowOf('Amy'), tiers.get('T2') ?? '', 1), handPlace(rowOf('Cat'), tiers.get('T1') ?? '', 1)]);
        await w.valuations.replaceSlotPrices({ source: ValuationSource.AUTO_ODDS, slot, salaryCap: SALARY_CAP, prices: [{ sportEventParticipantId: rowOf('Bob'), rosterSize: 3, price: 5_000 }, { sportEventParticipantId: rowOf('Bob'), rosterSize: 4, price: 4_000 }] });
        await w.valuations.replaceSlotPrices({ source: ValuationSource.AUTO_ODDS, slot: otherSlot, salaryCap: SALARY_CAP, prices: samePriceForEverySize([{ sportEventParticipantId: other.rowOf('Elsewhere'), price: 5_000 }]) });

        const found = await w.valuations.findPickValuesOfRows(slot.id, TierSetKind.FIELD, [rowOf('Amy'), rowOf('Bob'), rowOf('Unvalued'), other.rowOf('Elsewhere')], 4);

        expect(new Map(found.map(({ sportEventParticipantId, ...value }) => [sportEventParticipantId, value]))).toEqual(new Map([
          [rowOf('Amy'), { tierNumber: 2, price: null }],
          [rowOf('Bob'), { tierNumber: null, price: 4_000 }],
        ]));
        expect((await w.valuations.findPickValuesOfRows(slot.id, TierSetKind.FIELD, [rowOf('Bob')], 3)).map((row) => row.price)).toEqual([5_000]);
        expect((await w.valuations.findPickValuesOfRows(slot.id, TierSetKind.FIELD, [rowOf('Bob')], null)).map((row) => row.price)).toEqual([null]);
        expect(await w.valuations.findPickValuesOfRows(slot.id, TierSetKind.FIELD, [], 3)).toEqual([]);
      });
    });

    describe('SportEventSlotParticipantValuationRepository.findIdsOfRows', () => {
      it('answers the id of each named row\'s valuation in the slot by its row, leaving out a row not named, a row with none and another slot\'s, and none for no rows', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Amy', 'Bob', 'Unvalued']);
        const other = await fieldOf(w, league, ['Elsewhere'], 12);
        const [slot, otherSlot] = [await setSlotOf(w, event), await setSlotOf(w, other.event)];
        const tierId = (await tiersIn(w, slot.id, 1)).get('T1') ?? '';
        await w.valuations.assignTiers(slot, ['Amy', 'Bob'].map((name) => handPlace(rowOf(name), tierId, 1)));
        const idOf = new Map((await w.valuations.findBySlot(slot.id, TierSetKind.FIELD)).map((row) => [row.sportEventParticipantId, row.id]));

        expect(await w.valuations.findIdsOfRows(slot.id, TierSetKind.FIELD, [rowOf('Amy'), rowOf('Unvalued')])).toEqual(new Map([[rowOf('Amy'), idOf.get(rowOf('Amy'))]]));
        expect(await w.valuations.findIdsOfRows(otherSlot.id, TierSetKind.FIELD, [rowOf('Amy')])).toEqual(new Map());
        expect(await w.valuations.findIdsOfRows(slot.id, TierSetKind.FIELD, [])).toEqual(new Map());
      });
    });

    describe('SportEventSlotParticipantValuationRepository.findTierKeys', () => {
      it('answers each named valuation\'s tier by its key, null for none, leaving out a valuation not named (#3287)', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Amy', 'Bob', 'Cat']);
        const slot = await setSlotOf(w, event);
        const tiers = await tiersIn(w, slot.id, 2);
        await w.valuations.assignTiers(slot, [handPlace(rowOf('Amy'), tiers.get('T2') ?? '', 1), handPlace(rowOf('Cat'), tiers.get('T1') ?? '', 1)]);
        await w.valuations.replaceSlotPrices({ source: ValuationSource.AUTO_ODDS, slot, salaryCap: SALARY_CAP, prices: samePriceForEverySize([{ sportEventParticipantId: rowOf('Bob'), price: 4_000 }]) });
        const idOf = new Map((await w.valuations.findBySlot(slot.id, TierSetKind.FIELD)).map((row) => [row.sportEventParticipantId, row.id]));

        const found = await w.valuations.findTierKeys([idOf.get(rowOf('Amy')) ?? '', idOf.get(rowOf('Bob')) ?? '']);

        expect([...found].sort((left, right) => byText(left.id, right.id))).toEqual([
          { id: idOf.get(rowOf('Amy')), tierKey: 'T2' },
          { id: idOf.get(rowOf('Bob')), tierKey: null },
        ].sort((left, right) => byText(left.id ?? '', right.id ?? '')));
      });
    });

    describe('SportEventSlotParticipantValuationRepository.findBySlots', () => {
      it('answers the valuations of every slot named, not a slot not named', async () => {
        const w = world();
        const league = await w.sportLeague();
        const fields = [await fieldOf(w, league, ['Amy']), await fieldOf(w, league, ['Bob'], 12), await fieldOf(w, league, ['Cat'], 19)];
        const slots = [];
        for (const [index, { event, rowOf }] of fields.entries()) {
          const slot = await setSlotOf(w, event);
          slots.push(slot);
          await calculatedTiers(w, league, slot, [tierPlace(rowOf(['Amy', 'Bob', 'Cat'][index]), null, 1)]);
        }
        const found = await w.valuations.findBySlots([slots[0].id, slots[1].id], TierSetKind.FIELD);
        expect(found.map((row) => row.sportEventParticipantId).sort(byText)).toEqual([fields[0].rowOf('Amy'), fields[1].rowOf('Bob')].sort(byText));
      });
    });

    describe('SportEventSlotParticipantValuationRepository.assignTiers', () => {
      it('places the rows named in the slot\'s tiers and keeps their prices', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Amy', 'Bob']);
        const slot = await setSlotOf(w, event);
        const tiers = await tiersIn(w, slot.id, 1);
        await w.valuations.replaceSlotPrices({ source: ValuationSource.AUTO_ODDS, slot, salaryCap: SALARY_CAP, prices: samePriceForEverySize([{ sportEventParticipantId: rowOf('Amy'), price: 8_000 }]) });
        await w.valuations.assignTiers(slot, [handPlace(rowOf('Amy'), tiers.get('T1') ?? '', 1)]);
        const rows = await w.valuations.findBySlot(slot.id, TierSetKind.FIELD);
        expect(rows.map((row) => ({ row: row.sportEventParticipantId, tier: row.sportEventSlotTierId, order: row.tierOrderIndex, source: row.tierAssignedSource, pricedBy: row.priceAssignedSource })))
          .toEqual([{ row: rowOf('Amy'), tier: tiers.get('T1'), order: 1, source: null, pricedBy: ValuationSource.AUTO_ODDS }]);
        expect(await w.valuations.findSlotPrices([{ sportEventSlotId: slot.id, rosterSize: 3 }])).toEqual([{ sportEventSlotId: slot.id, rosterSize: 3, sportEventParticipantId: rowOf('Amy'), price: 8_000 }]);
      });
    });

    describe('SportEventSlotParticipantValuationRepository.assignSlotTiers', () => {
      it('places the rows and records the profile the slot was tiered with and how its field was filled, touching another slot\'s set not at all', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Amy']);
        const other = await w.event(league, { startsAt: at(12) });
        const slot = await setSlotOf(w, event);
        const tiers = await tiersIn(w, slot.id, 1);
        const platformTierProfileId = (await w.sportLeagues.findSettings(league.id))?.platformTierProfileId ?? '';
        await w.valuations.assignSlotTiers({ write: CALCULATED_TIERS, slot, tierSettings: { platformTierProfileId, spread: TierSpread.FIXED_SIZE }, assignments: [tierPlace(rowOf('Amy'), tiers.get('T1') ?? '', 1, ValuationSource.AUTO_ODDS)] });
        expect((await w.valuations.findBySlot(slot.id, TierSetKind.FIELD)).map((row) => row.sportEventSlotTierId)).toEqual([tiers.get('T1')]);
        expect((await setSlotOf(w, event)).tierSettings).not.toBeNull();
        expect((await setSlotOf(w, other)).tierSettings).toBeNull();
      });
    });

    describe('SportEventSlotParticipantValuationRepository.replaceSlotPrices', () => {
      const size = (rosterSize: number) => (sportEventParticipantId: string, price: number) => ({ sportEventParticipantId, rosterSize, price });
      const [for3, for4] = [size(3), size(4)];

      it('[leaves-others] replaces the prices of the rows named for every number of picks, keeps their tiers, and records the salary cap and what they were ordered by', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Amy', 'Bob']);
        const slot = await setSlotOf(w, event);
        const tiers = await tiersIn(w, slot.id, 1);
        const pricesNow = async () => (await w.valuations.findSlotPrices([{ sportEventSlotId: slot.id, rosterSize: 3 }, { sportEventSlotId: slot.id, rosterSize: 4 }, { sportEventSlotId: slot.id, rosterSize: 5 }]))
          .map((row) => [row.sportEventParticipantId === rowOf('Amy') ? 'Amy' : 'Bob', row.rosterSize, row.price].join(' ')).sort();
        await w.valuations.assignTiers(slot, [handPlace(rowOf('Amy'), tiers.get('T1') ?? '', 1)]);
        const prices = [for3(rowOf('Amy'), 9_000), for4(rowOf('Amy'), 8_000), { sportEventParticipantId: rowOf('Amy'), rosterSize: 5, price: 7_000 }, for3(rowOf('Bob'), 6_000)];

        await expect(w.valuations.replaceSlotPrices({ slot, salaryCap: 40_000, source: ValuationSource.AUTO_SEED, prices })).resolves.toBe('MADE');
        expect(await pricesNow()).toEqual(['Amy 3 9000', 'Amy 4 8000', 'Amy 5 7000', 'Bob 3 6000']);
        await expect(w.valuations.replaceSlotPrices({ slot, salaryCap: SALARY_CAP, source: ValuationSource.AUTO_ODDS, prices: [for3(rowOf('Amy'), 7_500), for4(rowOf('Amy'), 5_500)] })).resolves.toBe('MADE');

        // Amy's price for 5 picks is gone with the list that held it; Bob was not in this list.
        expect(await pricesNow()).toEqual(['Amy 3 7500', 'Amy 4 5500', 'Bob 3 6000']);
        const rows = await w.valuations.findBySlot(slot.id, TierSetKind.FIELD);
        expect(new Map(rows.map((row) => [row.sportEventParticipantId, [row.sportEventSlotTierId, row.priceAssignedSource]]))).toEqual(new Map([
          [rowOf('Amy'), [tiers.get('T1'), ValuationSource.AUTO_ODDS]],
          [rowOf('Bob'), [null, ValuationSource.AUTO_SEED]],
        ]));
        expect((await setSlotOf(w, event)).salaryCap).toBe(SALARY_CAP);
      });

      it('answers UNCHANGED for the same list again, and MADE when one price, the salary cap or what ordered them differs', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Amy']);
        const slot = await setSlotOf(w, event);
        const list = { slot, salaryCap: SALARY_CAP, source: ValuationSource.AUTO_ODDS, prices: [for3(rowOf('Amy'), 7_500), for4(rowOf('Amy'), 5_500)] };

        const results = [];
        for (const next of [list, list, { ...list, prices: [for3(rowOf('Amy'), 7_500), for4(rowOf('Amy'), 5_400)] }, list, { ...list, salaryCap: 60_000 }, list, { ...list, source: ValuationSource.AUTO_SEED }]) results.push(await w.valuations.replaceSlotPrices(next));

        expect(results).toEqual(['MADE', 'UNCHANGED', 'MADE', 'MADE', 'MADE', 'MADE', 'MADE']);
      });
    });

    describe('SportEventSlotParticipantValuationRepository.findSlotPrices', () => {
      it('answers each slot asked about with its prices for the number of picks asked, none of another number or slot, and none for no asks', async () => {
        const w = world();
        const league = await w.sportLeague();
        const [one, two] = [await fieldOf(w, league, ['Amy']), await fieldOf(w, league, ['Bob'], 12)];
        const [slotOne, slotTwo] = [await setSlotOf(w, one.event), await setSlotOf(w, two.event)];
        const pricesFor = (row: string) => [3, 4].map((rosterSize) => ({ sportEventParticipantId: row, rosterSize, price: rosterSize * 1_000 }));
        await w.valuations.replaceSlotPrices({ slot: slotOne, salaryCap: SALARY_CAP, source: ValuationSource.AUTO_ODDS, prices: pricesFor(one.rowOf('Amy')) });
        await w.valuations.replaceSlotPrices({ slot: slotTwo, salaryCap: SALARY_CAP, source: ValuationSource.AUTO_ODDS, prices: pricesFor(two.rowOf('Bob')) });

        const found = await w.valuations.findSlotPrices([{ sportEventSlotId: slotOne.id, rosterSize: 3 }, { sportEventSlotId: slotTwo.id, rosterSize: 4 }]);

        expect([...found].sort((left, right) => left.rosterSize - right.rosterSize)).toEqual([
          { sportEventSlotId: slotOne.id, rosterSize: 3, sportEventParticipantId: one.rowOf('Amy'), price: 3_000 },
          { sportEventSlotId: slotTwo.id, rosterSize: 4, sportEventParticipantId: two.rowOf('Bob'), price: 4_000 },
        ]);
        expect(await w.valuations.findSlotPrices([])).toEqual([]);
      });
    });

    describe('SportEventRepository.countUntieredActiveParticipants', () => {
      it('counts one slot\'s active field rows in no tier, not a withdrawn row nor one placed beyond a capped last tier, and 0 for an empty field', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Tiered', 'Untiered', 'Beyond', { name: 'Withdrawn', status: SportEventParticipantStatus.WITHDRAWN }]);
        const empty = await fieldOf(w, league, [], 12);
        const slot = await setSlotOf(w, event);
        const emptySlot = await setSlotOf(w, empty.event);
        const tiers = await tiersIn(w, slot.id, 1);
        await calculatedTiers(w, league, slot, [tierPlace(rowOf('Tiered'), tiers.get('T1') ?? '', 1), tierPlace(rowOf('Beyond'), null, 2)]);
        expect(await w.events.countUntieredActiveParticipants(slot)).toBe(1);
        expect(await w.events.countUntieredActiveParticipants(emptySlot)).toBe(0);
      });
    });

    describe('SportEventRepository.countUnpricedActiveParticipants', () => {
      it('counts one slot\'s active field rows with no price, not a withdrawn row', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Priced', 'Unpriced', 'Tiered Only', { name: 'Withdrawn', status: SportEventParticipantStatus.WITHDRAWN }]);
        const slot = await setSlotOf(w, event);
        const tiers = await tiersIn(w, slot.id, 1);
        await w.valuations.replaceSlotPrices({ source: ValuationSource.AUTO_ODDS, slot, salaryCap: SALARY_CAP, prices: samePriceForEverySize([{ sportEventParticipantId: rowOf('Priced'), price: 6_000 }]) });
        await w.valuations.assignTiers(slot, [handPlace(rowOf('Tiered Only'), tiers.get('T1') ?? '', 1)]);
        expect(await w.events.countUnpricedActiveParticipants(slot)).toBe(2);
      });
    });

    describe('SportEventRepository.countTiers', () => {
      it('counts each slot\'s tiers by set kind, 0 for a slot with none', async () => {
        const w = world();
        const league = await w.sportLeague();
        const slot = await setSlotOf(w, await w.event(league, { startsAt: at(5) }));
        const bare = await setSlotOf(w, await w.event(league, { startsAt: at(12) }));
        await tiersIn(w, slot.id, 3);
        const counts = await w.events.countTiers([slot.id, bare.id], [TierSetKind.FIELD]);
        expect(counts.get(TierSetKind.FIELD)).toEqual(new Map([[slot.id, 3], [bare.id, 0]]));
      });
    });

    describe('SportEventRepository.findEmptyTierNumbers', () => {
      it('answers the numbers of one slot\'s tiers no active row is in, in order, a tier holding only a withdrawn row among them, and none for a slot with no tiers', async () => {
        const w = world();
        const league = await w.sportLeague();
        const { event, rowOf } = await fieldOf(w, league, ['Amy', { name: 'Withdrawn', status: SportEventParticipantStatus.WITHDRAWN }]);
        const slot = await setSlotOf(w, event);
        const bare = await setSlotOf(w, await w.event(league, { startsAt: at(12) }));
        const tiers = await tiersIn(w, slot.id, 4);
        await w.valuations.assignTiers(slot, [handPlace(rowOf('Amy'), tiers.get('T2') ?? '', 1), handPlace(rowOf('Withdrawn'), tiers.get('T3') ?? '', 1)]);
        expect(await w.events.findEmptyTierNumbers(slot.id)).toEqual([1, 3, 4]);
        expect(await w.events.findEmptyTierNumbers(bare.id)).toEqual([]);
      });
    });
  },
);

describe('one slot\'s tiers and valuations read by name, however many are named', () => {
  /** An event with `rows` field rows, each placed first in a tier of its own. */
  async function eachRowInItsTier(rows: number) {
    const w = await postgresSportEvents();
    const league = await w.sportLeague();
    const names = Array.from({ length: rows }, (_, index) => `Row ${String(index + 1)}`);
    const { event, rowOf } = await fieldOf(w, league, names);
    const slot = await setSlotOf(w, event);
    const tiers = await tiersIn(w, slot.id, rows);
    await w.valuations.assignTiers(slot, names.map((name, index) => handPlace(rowOf(name), tiers.get(`T${String(index + 1)}`) ?? '', 1)));
    return { w, slot, tiers, rowIds: names.map(rowOf) };
  }

  it('SportEventSlotTierRepository.findByKeys sends the same statements for 2 keys as for 20', async () => {
    await expectSameStatementCount({ seed: eachRowInItsTier, call: ({ w, slot, tiers }) => w.tiers.findByKeys(slot.id, TierSetKind.FIELD, [...tiers.keys()]), rowsShown: (found) => found.length });
  });

  it('SportEventSlotParticipantValuationRepository.findLastPlaces sends the same statements for 2 tiers as for 20', async () => {
    await expectSameStatementCount({ seed: eachRowInItsTier, call: ({ w, tiers }) => w.valuations.findLastPlaces([...tiers.values()], []), rowsShown: (found) => found.size });
  });

  it('SportEventSlotParticipantValuationRepository.findOfRows sends the same statements for 2 rows as for 20', async () => {
    await expectSameStatementCount({ seed: eachRowInItsTier, call: ({ w, slot, rowIds }) => w.valuations.findOfRows(slot.id, TierSetKind.FIELD, rowIds), rowsShown: (found) => found.length });
  });

  it('SportEventSlotParticipantValuationRepository.findPickValuesOfRows sends the same statements for 2 rows as for 20', async () => {
    await expectSameStatementCount({ seed: eachRowInItsTier, call: ({ w, slot, rowIds }) => w.valuations.findPickValuesOfRows(slot.id, TierSetKind.FIELD, rowIds, 3), rowsShown: (found) => found.length });
  });

  it('SportEventSlotParticipantValuationRepository.findIdsOfRows sends the same statements for 2 rows as for 20', async () => {
    await expectSameStatementCount({ seed: eachRowInItsTier, call: ({ w, slot, rowIds }) => w.valuations.findIdsOfRows(slot.id, TierSetKind.FIELD, rowIds), rowsShown: (found) => found.size });
  });
});
