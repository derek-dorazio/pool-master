/**
 * The sport catalog's and events' contract: the sport, sport league, participant, provider mapping,
 * profile and event reads and writes of the in-memory sport events store, the same cases against
 * their Prisma adapters (rules/testing-rules.md §2 *In-memory fakes*). A read across every league
 * (a sport's events) is asserted on the case's rows.
 */
import { randomUUID } from 'node:crypto';
import { newEventIds } from '../../support/sport-event-rows';
import { EventGrouping, unheldFactsWriteOf, ProviderCode, SeasonSlotStatus, Sport, SportEventParticipantStatus, SportEventStatus } from '@poolmaster/shared/domain';
import { TEST_PROVIDER_ROWS } from '../../support/balldontlie-provider-rows';
import { InMemorySportEvents } from '../../support/in-memory-sport-events';
import { setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { describeRepositoryContract } from '../repository-contract';
import { afterSportEventsWorlds, among, at, binding, byText, ids, inMemorySportEvents, NOW, postgresSportEvents, SOURCE, YEAR, type SportEventsWorld } from './sport-events-world';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await afterSportEventsWorlds();
  await teardownIntegrationTests();
});

describeRepositoryContract<SportEventsWorld>(
  'Sport events',
  { postgres: postgresSportEvents, inMemory: () => inMemorySportEvents(new InMemorySportEvents()) },
  (world) => {
    describe('SportRepository.findById', () => {
      it('answers the sport by its id, and null for an id no sport has', async () => {
        const w = world();
        const league = await w.sportLeague();
        expect((await w.sports.findById(league.sportId))?.sport).toBe(Sport.GOLF);
        expect(await w.sports.findById(randomUUID())).toBeNull();
      });
    });

    describe('SportLeagueRepository.findById', () => {
      it('answers the sport league by its id, switched off as it is, and null for an id no league has', async () => {
        const w = world();
        const league = await w.sportLeague({ isActive: false });
        await w.sportLeague();
        const found = await w.sportLeagues.findById(league.id);
        expect({ id: found?.id, isActive: found?.isActive }).toEqual({ id: league.id, isActive: false });
        expect(await w.sportLeagues.findById(randomUUID())).toBeNull();
      });
    });

    describe('ParticipantRepository.findByIds', () => {
      it('answers the participants named, by name, leaving out one not named and an unknown id', async () => {
        const w = world();
        const league = await w.sportLeague();
        const zed = await w.participant(league.id, 'Zed Player');
        const amy = await w.participant(league.id, 'Amy Player');
        await w.participant(league.id, 'Bob Player');
        expect(ids(await w.participants.findByIds([zed, amy, randomUUID()]))).toEqual([amy, zed]);
      });
    });

    describe('ParticipantRepository.findBySportLeague', () => {
      it('answers the league\'s roster best rank first and unranked by name, or with testData its test participants alone, never another league\'s', async () => {
        const w = world();
        const league = await w.sportLeague();
        const other = await w.sportLeague();
        const unranked = await w.participant(league.id, 'Zed Player');
        const second = await w.participant(league.id, 'Bob Player', { ranking: 2 });
        const first = await w.participant(league.id, 'Amy Player', { ranking: 1 });
        const alsoUnranked = await w.participant(league.id, 'Cal Player');
        const tester = await w.participant(league.id, 'Test Player', { isTestData: true });
        await w.participant(other.id, 'Elsewhere Player');
        expect(ids(await w.participants.findBySportLeague(league.id))).toEqual([first, second, alsoUnranked, unranked]);
        expect(ids(await w.participants.findBySportLeague(league.id, true))).toEqual([tester]);
      });
    });

    describe('ParticipantRepository.findFieldCandidates', () => {
      it('answers the league\'s participants a field may take best rank first and unranked by name, or with testData its test participants alone, never another league\'s (#3715)', async () => {
        const w = world();
        const league = await w.sportLeague();
        const other = await w.sportLeague();
        const unranked = await w.participant(league.id, 'Zed Player');
        const first = await w.participant(league.id, 'Amy Player', { ranking: 1 });
        const tester = await w.participant(league.id, 'Test Player', { isTestData: true });
        await w.participant(other.id, 'Elsewhere Player');
        const sportLeagueSeasonId = randomUUID();
        expect(ids(await w.participants.findFieldCandidates({ sportLeagueId: league.id, sportLeagueSeasonId, testData: false }))).toEqual([first, unranked]);
        expect(ids(await w.participants.findFieldCandidates({ sportLeagueId: league.id, sportLeagueSeasonId, testData: true }))).toEqual([tester]);
      });
    });

    describe('ParticipantRepository.findNotPickable', () => {
      it('answers none of the participants sent when no roster row of the Season places them at a position no field picks, and none for no ids (#3715)', async () => {
        const w = world();
        const league = await w.sportLeague();
        const player = await w.participant(league.id, 'Amy Player');
        expect(await w.participants.findNotPickable({ sportLeagueSeasonId: randomUUID(), participantIds: [player] })).toEqual([]);
        expect(await w.participants.findNotPickable({ sportLeagueSeasonId: randomUUID(), participantIds: [] })).toEqual([]);
      });
    });

    describe('ProfileRepository.findBySportLeague of tier profiles', () => {
      it('answers the tier profile the sport league names, and null for a league that does not exist', async () => {
        const w = world();
        const league = await w.sportLeague();
        const named = (await w.sportLeagues.findById(league.id))?.platformTierProfileId;
        expect((await w.tierProfiles.findBySportLeague(league.id))?.id).toBe(named);
        expect(await w.tierProfiles.findBySportLeague(randomUUID())).toBeNull();
      });
    });

    describe('ProfileRepository.findById of tier profiles', () => {
      it('answers the tier profile by its id, and null for an id no profile has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const named = (await w.sportLeagues.findById(league.id))?.platformTierProfileId ?? '';
        expect((await w.tierProfiles.findById(named))?.id).toBe(named);
        expect(await w.tierProfiles.findById(randomUUID())).toBeNull();
      });
    });

    describe('ProfileRepository.findBySportLeague of pricing profiles', () => {
      it('answers the pricing profile the sport league names, and null for a league that does not exist', async () => {
        const w = world();
        const league = await w.sportLeague();
        const named = (await w.sportLeagues.findById(league.id))?.platformPricingProfileId;
        expect((await w.pricingProfiles.findBySportLeague(league.id))?.id).toBe(named);
        expect(await w.pricingProfiles.findBySportLeague(randomUUID())).toBeNull();
      });
    });

    describe('ProfileRepository.findById of pricing profiles', () => {
      it('answers the pricing profile by its id, and null for an id no profile has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const named = (await w.sportLeagues.findById(league.id))?.platformPricingProfileId ?? '';
        expect((await w.pricingProfiles.findById(named))?.id).toBe(named);
        expect(await w.pricingProfiles.findById(randomUUID())).toBeNull();
      });
    });

    describe('ParticipantProviderMappingRepository.findByParticipantIds', () => {
      it('answers every mapping of the participants named, not another participant\'s', async () => {
        const w = world();
        const league = await w.sportLeague();
        const amy = await w.participant(league.id, 'Amy');
        const bob = await w.participant(league.id, 'Bob');
        const cat = await w.participant(league.id, 'Cat');
        await w.mappings.bind(binding(amy, league.id, 'A-1'));
        await w.mappings.bind(binding(bob, league.id, 'B-1'));
        await w.mappings.bind(binding(cat, league.id, 'C-1'));
        const found = await w.mappings.findByParticipantIds([amy, bob]);
        expect(found.map((row) => row.externalId).sort(byText)).toEqual(['A-1', 'B-1']);
      });
    });

    describe('ParticipantProviderMappingRepository.findByProviderExternalIds', () => {
      it('answers the mappings of the feed ids named in the event\'s league, not the same feed id in another league nor an unnamed id', async () => {
        const w = world();
        const league = await w.sportLeague();
        const other = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(10) });
        const amy = await w.participant(league.id, 'Amy');
        const elsewhere = await w.participant(other.id, 'Amy Elsewhere');
        await w.mappings.bind(binding(amy, league.id, 'Y-1'));
        await w.mappings.bind(binding(elsewhere, other.id, 'Y-1'));
        await w.mappings.bind(binding(await w.participant(league.id, 'Bob'), league.id, 'Y-2'));
        const found = await w.mappings.findByProviderExternalIds(ProviderCode.BALLDONTLIE, { sportEventId: event }, ['Y-1', 'Y-3']);
        expect(found.map((row) => row.participantId)).toEqual([amy]);
      });
    });

    describe('ParticipantProviderMappingRepository.findProvider', () => {
      it('answers the Provider row of the id named with its code, and none for an id no row has', async () => {
        const w = world();
        const row = TEST_PROVIDER_ROWS.POOLMASTER;
        expect(await w.mappings.findProvider(row.id)).toEqual({ id: row.id, code: ProviderCode.POOLMASTER });
        expect(await w.mappings.findProvider(randomUUID())).toBeNull();
      });
    });

    describe('ParticipantProviderMappingRepository.bind', () => {
      it('moves a feed id already bound in the league to the participant now named, keeping the one mapping row', async () => {
        const w = world();
        const league = await w.sportLeague();
        const amy = await w.participant(league.id, 'Amy');
        const bob = await w.participant(league.id, 'Bob');
        const first = await w.mappings.bind(binding(amy, league.id, 'Z-1'));
        const moved = await w.mappings.bind(binding(bob, league.id, 'Z-1'));
        expect({ id: moved?.id, participantId: moved?.participantId, providerName: moved?.providerName }).toEqual({ id: first?.id, participantId: bob, providerName: TEST_PROVIDER_ROWS.BALLDONTLIE.name });
        expect((await w.mappings.findByParticipantIds([amy, bob])).map((row) => row.participantId)).toEqual([bob]);
      });

      it('answers null for a provider id no provider has, binding nothing', async () => {
        const w = world();
        const league = await w.sportLeague();
        const amy = await w.participant(league.id, 'Amy');
        expect(await w.mappings.bind({ ...binding(amy, league.id, 'Q-1'), providerId: randomUUID() })).toBeNull();
        expect(await w.mappings.findByParticipantIds([amy])).toEqual([]);
      });
    });

    describe('SportEventRepository.findById', () => {
      it('answers the event by its id, and null for an id no event has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { name: 'The Open', startsAt: at(5) });
        const found = await w.events.findById(event);
        expect({ id: found?.id, name: found?.name, sportLeagueId: found?.sportLeagueId, championshipYear: found?.championshipYear }).toEqual({ id: event, name: 'The Open', sportLeagueId: league.id, championshipYear: YEAR });
        expect(await w.events.findById(randomUUID())).toBeNull();
      });
    });

    describe('SportEventRepository.findNameShape', () => {
      it('answers who names the event from its slot: a synced event of a competition with no proper name, a test event as one, and null for an id no event has (#3285)', async () => {
        const w = world();
        const league = await w.sportLeague();
        const synced = await w.event(league, { name: 'The Open', startsAt: at(5) });
        const test = await w.event(league, { name: 'Test Open', startsAt: at(12), testEvent: true });
        expect(await w.events.findNameShape(synced)).toEqual({ handEntry: { testEvent: false, fedKinds: [] }, eventGrouping: EventGrouping.ONE_EVENT, competitionName: null });
        expect(await w.events.findNameShape(test)).toEqual({ handEntry: { testEvent: true, fedKinds: [] }, eventGrouping: EventGrouping.ONE_EVENT, competitionName: null });
        expect(await w.events.findNameShape(randomUUID())).toBeNull();
      });
    });

    describe('SportEventRepository.writeFacts', () => {
      it('writes the named event\'s name and venue as sent, a venue cleared with null and an omitted fact kept, leaving another event as it was (#3285)', async () => {
        const w = world();
        const league = await w.sportLeague();
        const written = await w.event(league, { name: 'The Open', startsAt: at(5) });
        const other = await w.event(league, { name: 'The Other Open', startsAt: at(12) });
        const enterableFacts = unheldFactsWriteOf({ kind: 'UNFED', userId: 'admin-1' }, NOW);
        await w.events.writeFacts({ sportEventId: written, values: { name: 'The 153rd Open', venue: 'Royal Troon' }, enterableFacts });
        await w.events.writeFacts({ sportEventId: written, values: { venue: null }, enterableFacts });
        const [after, untouched] = [await w.events.findById(written), await w.events.findById(other)];
        expect([after?.name, after?.venue ?? null, untouched?.name]).toEqual(['The 153rd Open', null, 'The Other Open']);
      });
    });

    describe('SportEventRepository.findByIds', () => {
      it('answers the events named, leaving out one not named and an unknown id', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await w.event(league, { startsAt: at(5) });
        const second = await w.event(league, { startsAt: at(12) });
        await w.event(league, { startsAt: at(19) });
        expect(ids(await w.events.findByIds([second, first, randomUUID()])).sort(byText)).toEqual([first, second].sort(byText));
        expect(await w.events.findByIds([])).toEqual([]);
      });
    });

    describe('SportEventRepository.findFieldKey', () => {
      it('answers the event\'s results and field versions as they stand, with no participant versions for an event with no field, and null for an unknown id', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5) });
        await w.events.markResultsChanged([event], []);
        await w.events.markFieldChanged([event]);

        expect(await w.events.findFieldKey(event)).toEqual({ resultsVersion: await w.resultsVersionOf(event), fieldVersion: await w.fieldVersionOf(event), participantVersions: 0 });
        expect(await w.events.findFieldKey(randomUUID())).toBeNull();
      });
    });

    describe('SportEventRepository.markFieldChanged', () => {
      it('[leaves-others] moves each named event\'s field version up by one, once for an id named twice, leaving its results version, an event not named and an unknown id alone', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await w.event(league, { startsAt: at(5) });
        const second = await w.event(league, { startsAt: at(12) });
        const untouched = await w.event(league, { startsAt: at(19) });
        const before = await Promise.all([first, second, untouched].map((id) => w.fieldVersionOf(id)));
        const results = await w.resultsVersionOf(first);

        await w.events.markFieldChanged([first, second, first, randomUUID()]);
        await w.events.markFieldChanged([]);

        expect(await Promise.all([first, second, untouched].map((id) => w.fieldVersionOf(id)))).toEqual([before[0] + 1, before[1] + 1, before[2]]);
        expect(await w.resultsVersionOf(first)).toBe(results);
      });
    });

    describe('SportEventRepository.markResultsChanged', () => {
      it('[leaves-others] moves each named event\'s results version up by one, leaving an event not named and an unknown id alone', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await w.event(league, { startsAt: at(5) });
        const second = await w.event(league, { startsAt: at(12) });
        const untouched = await w.event(league, { startsAt: at(19) });
        const before = await Promise.all([first, second, untouched].map((id) => w.resultsVersionOf(id)));

        await w.events.markResultsChanged([first, second, randomUUID()], []);

        expect(await Promise.all([first, second, untouched].map((id) => w.resultsVersionOf(id)))).toEqual([before[0] + 1, before[1] + 1, before[2]]);
      });
    });

    describe('SportEventRepository.markScheduleChanged', () => {
      it('[leaves-others] moves each named event\'s schedule version up by one, once for an id named twice, leaving its results version, an event not named and an unknown id alone', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await w.event(league, { startsAt: at(5) });
        const second = await w.event(league, { startsAt: at(12) });
        const untouched = await w.event(league, { startsAt: at(19) });
        const before = await Promise.all([first, second, untouched].map((id) => w.scheduleVersionOf(id)));
        const results = await w.resultsVersionOf(first);

        await w.events.markScheduleChanged([first, second, first, randomUUID()]);
        await w.events.markScheduleChanged([]);

        expect(await Promise.all([first, second, untouched].map((id) => w.scheduleVersionOf(id)))).toEqual([before[0] + 1, before[1] + 1, before[2]]);
        expect(await w.resultsVersionOf(first)).toBe(results);
      });
    });

    describe('SportEventRepository.findByProviderRefs', () => {
      it('answers the league\'s events the provider knows by the ids named, not another league\'s event with the same id', async () => {
        const w = world();
        const league = await w.sportLeague();
        const other = await w.sportLeague();
        const mapped = await w.event(league, { startsAt: at(5) });
        const unnamed = await w.event(league, { startsAt: at(12) });
        await w.event(league, { startsAt: at(19) });
        const elsewhere = await w.event(other, { startsAt: at(5) });
        await w.mapEvent(mapped, 'E-1');
        await w.mapEvent(unnamed, 'E-2');
        await w.mapEvent(elsewhere, 'E-1');
        expect(ids(await w.events.findByProviderRefs(SOURCE, league.id, ['E-1', 'E-9']))).toEqual([mapped]);
        expect(await w.events.findByProviderRefs(SOURCE, league.id, [])).toEqual([]);
      });
    });

    describe('SportEventRepository.deleteProviderRefs', () => {
      it('[leaves-others] removes the provider\'s ids of the events named and leaves another event\'s id', async () => {
        const w = world();
        const league = await w.sportLeague();
        const named = await w.event(league, { startsAt: at(5) });
        const kept = await w.event(league, { startsAt: at(12) });
        await w.mapEvent(named, 'D-1');
        await w.mapEvent(kept, 'D-2');
        await w.events.deleteProviderRefs(SOURCE, [named]);
        expect((await w.events.findById(named))?.providerMappings).toEqual([]);
        expect((await w.events.findById(kept))?.providerMappings.map((mapping) => mapping.externalId)).toEqual(['D-2']);
      });
    });

    describe('SportEventRepository.findFieldFeedIds', () => {
      it('answers each event\'s active field as its feed ids in the league, leaving out a withdrawn row, another league\'s id and an event with no field', async () => {
        const w = world();
        const league = await w.sportLeague();
        const other = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5) });
        const empty = await w.event(league, { startsAt: at(12) });
        const amy = await w.participant(league.id, 'Amy');
        const bob = await w.participant(league.id, 'Bob');
        const cat = await w.participant(league.id, 'Cat');
        await w.mappings.bind(binding(amy, league.id, 'F-1'));
        await w.mappings.bind(binding(bob, league.id, 'F-2'));
        await w.mappings.bind(binding(cat, other.id, 'F-3'));
        await w.enter(event, amy);
        await w.enter(event, bob, { status: SportEventParticipantStatus.WITHDRAWN });
        await w.enter(event, cat);
        const feeds = await w.events.findFieldFeedIds(SOURCE, league.id, [event, empty]);
        expect([...feeds.keys()]).toEqual([event]);
        expect([...(feeds.get(event) ?? [])]).toEqual(['F-1']);
      });
    });

    describe('SportEventRepository.findOfferableBySport', () => {
      it('answers a root admin every event of the sport a contest can be made on, by start then name, switched-off leagues included and drafts and finished events left out', async () => {
        const w = world();
        const league = await w.sportLeague();
        const off = await w.sportLeague({ isActive: false });
        const later = await w.event(league, { name: 'A Later', startsAt: at(20) });
        const draft = await w.event(league, { name: 'B Draft', startsAt: at(10), status: SportEventStatus.DRAFT });
        const sameStartFirst = await w.event(off, { name: 'A Same', startsAt: at(10) });
        const live = await w.event(league, { name: 'C Live', startsAt: at(15), status: SportEventStatus.IN_PROGRESS });
        const done = await w.event(league, { name: 'Done', startsAt: at(1), status: SportEventStatus.COMPLETED });
        const found = await w.events.findOfferableBySport(Sport.GOLF);
        expect(among(ids(found), [later, draft, sameStartFirst, live, done])).toEqual([sameStartFirst, live, later]);
      });
    });

    describe('SportEventRepository.findReleasedOfferableBySport', () => {
      it('answers a member only released events of sport leagues switched on', async () => {
        const w = world();
        const league = await w.sportLeague();
        const off = await w.sportLeague({ isActive: false });
        const released = await w.event(league, { startsAt: at(10) });
        const draft = await w.event(league, { startsAt: at(11), status: SportEventStatus.DRAFT });
        const switchedOff = await w.event(off, { startsAt: at(12) });
        const found = await w.events.findReleasedOfferableBySport(Sport.GOLF);
        expect(among(ids(found), [released, draft, switchedOff])).toEqual([released]);
      });
    });

    describe('SportEventRepository.findBySeason', () => {
      it('answers the Season\'s events by start then name, its draft included, not another Season\'s', async () => {
        const w = world();
        const league = await w.sportLeague();
        const nextSeason = await w.season(league.id, YEAR + 1);
        const later = await w.event(league, { name: 'Later', startsAt: at(20) });
        const draft = await w.event(league, { name: 'B Draft', startsAt: at(10), status: SportEventStatus.DRAFT });
        const same = await w.event(league, { name: 'A Same', startsAt: at(10) });
        await w.event(league, { startsAt: at(380), seasonId: nextSeason });
        expect(ids(await w.events.findBySeason(league.seasonId))).toEqual([same, draft, later]);
      });
    });

    describe('SportEventRepository.findReleasedBySeason', () => {
      it('answers the Season\'s released events by start then name, leaving out its draft and another Season\'s', async () => {
        const w = world();
        const league = await w.sportLeague();
        const nextSeason = await w.season(league.id, YEAR + 1);
        const later = await w.event(league, { name: 'Later', startsAt: at(20) });
        await w.event(league, { name: 'B Draft', startsAt: at(10), status: SportEventStatus.DRAFT });
        const same = await w.event(league, { name: 'A Same', startsAt: at(10) });
        await w.event(league, { startsAt: at(380), seasonId: nextSeason });
        expect(ids(await w.events.findReleasedBySeason(league.seasonId))).toEqual([same, later]);
      });
    });

    describe('SportEventRepository.findBySportLeague', () => {
      it('answers the league\'s events of every Season by start then name, or only those in the statuses named', async () => {
        const w = world();
        const league = await w.sportLeague();
        const other = await w.sportLeague();
        const nextSeason = await w.season(league.id, YEAR + 1);
        const nextYear = await w.event(league, { name: 'Next', startsAt: at(380), seasonId: nextSeason });
        const draft = await w.event(league, { name: 'B Draft', startsAt: at(10), status: SportEventStatus.DRAFT });
        const same = await w.event(league, { name: 'A Same', startsAt: at(10) });
        await w.event(other, { startsAt: at(10) });
        expect(ids(await w.events.findBySportLeague(league.id))).toEqual([same, draft, nextYear]);
        expect(ids(await w.events.findBySportLeague(league.id, [SportEventStatus.DRAFT]))).toEqual([draft]);
      });
    });

    describe('SportEventRepository.createMany', () => {
      it('creates the events in one insert, answering them in the order given', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await w.event(league, { name: 'First', startsAt: at(5) });
        const second = await w.event(league, { name: 'Second', startsAt: at(12) });
        expect((await w.events.findByIds([first, second])).map((event) => event.name ?? '').sort(byText)).toEqual(['First', 'Second']);
        expect(await w.events.createMany([], newEventIds(0))).toEqual([]);
      });
    });

    describe('SportEventRepository.edit', () => {
      it('writes the fields given, leaves the rest, and touches no other event', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { name: 'Before', startsAt: at(5) });
        const other = await w.event(league, { name: 'Other', startsAt: at(12) });
        const updated = await w.events.edit(event, { name: 'After', venue: 'Augusta', autoLifecycleEnabled: false });
        expect({ name: updated.name, venue: updated.venue, autoLifecycleEnabled: updated.autoLifecycleEnabled, status: updated.status }).toEqual({ name: 'After', venue: 'Augusta', autoLifecycleEnabled: false, status: SportEventStatus.SCHEDULED });
        expect((await w.events.findById(other))?.name).toBe('Other');
      });
    });

    describe('SportEventRepository.moveStatus', () => {
      it('[leaves-others] moves the event while it is in a status the move starts from, answers its id, and answers none once it has moved on', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5), status: SportEventStatus.DRAFT });
        const other = await w.event(league, { startsAt: at(12), status: SportEventStatus.DRAFT });
        const release = { from: [SportEventStatus.DRAFT], to: SportEventStatus.SCHEDULED } as const;
        await expect(w.events.moveStatus([event], { ...release, release: { releasedAt: NOW, autoReleaseCheck: null } })).resolves.toEqual([event]);
        expect((await w.events.findById(event))?.status).toBe(SportEventStatus.SCHEDULED);
        await expect(w.events.moveStatus([event], release)).resolves.toEqual([]);
        expect((await w.events.findById(other))?.status).toBe(SportEventStatus.DRAFT);
        await expect(w.events.moveStatus([randomUUID()], release)).resolves.toEqual([]);
      });

      it('writes the end date given with the move', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(-5), status: SportEventStatus.IN_PROGRESS });
        await w.events.moveStatus([event], { from: [SportEventStatus.IN_PROGRESS], to: SportEventStatus.COMPLETED, endDate: at(-1) });
        expect((await w.events.findById(event))?.endDate).toEqual(at(-1));
      });
    });

    describe('SportEventRepository.delete', () => {
      it('deletes the event with its field and rounds, leaving another event whole', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5) });
        const kept = await w.event(league, { startsAt: at(12) });
        const amy = await w.participant(league.id, 'Amy');
        await w.enter(event, amy);
        await w.enter(kept, amy);
        await w.roundsOn(event, 2);
        await w.roundsOn(kept, 2);
        await w.events.delete(event);
        expect(await w.events.findById(event)).toBeNull();
        expect(await w.field.findBySportEvent(event)).toEqual([]);
        expect(await w.rounds.findBySportEvent(event)).toEqual([]);
        expect((await w.field.findBySportEvent(kept)).map((row) => row.participantId)).toEqual([amy]);
        expect((await w.rounds.findBySportEvent(kept)).map((round) => round.roundNumber)).toEqual([1, 2]);
      });
    });

    describe('SportEventRepository.countParticipants', () => {
      it('counts each event\'s field rows, withdrawn ones too, 0 for an event with none', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5) });
        const empty = await w.event(league, { startsAt: at(12) });
        await w.enter(event, await w.participant(league.id, 'Amy'));
        await w.enter(event, await w.participant(league.id, 'Bob'), { status: SportEventParticipantStatus.WITHDRAWN });
        expect(await w.events.countParticipants([event, empty])).toEqual(new Map([[event, 2], [empty, 0]]));
      });
    });

    describe('SportEventRepository.findHandEntryState', () => {
      it('answers whether the event is on a test slot and the kinds a provider feeds it by: a test event of a league no provider syncs is fed by none, as is an event the sync keeps; null for no event', async () => {
        const w = world();
        const league = await w.sportLeague();
        const test = await w.event(league, { startsAt: at(5), testEvent: true });
        const synced = await w.event(league, { startsAt: at(12) });
        expect(await w.events.findHandEntryState(test)).toEqual({ testEvent: true, fedKinds: [] });
        expect(await w.events.findHandEntryState(synced)).toEqual({ testEvent: false, fedKinds: [] });
        expect(await w.events.findHandEntryState(randomUUID())).toBeNull();
      });
    });

    describe('SportEventRepository.findReleaseFacts', () => {
      it('counts the event\'s scheduled rounds and, for an event that pairs by seed, its active field rows with no seed', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5) });
        const other = await w.event(league, { startsAt: at(12) });
        await w.roundsOn(event, 3);
        await w.roundsOn(other, 1);
        await w.enter(event, await w.participant(league.id, 'Seeded'), { seedNumber: 1 });
        await w.enter(event, await w.participant(league.id, 'Unseeded'));
        await w.enter(event, await w.participant(league.id, 'Withdrawn'), { status: SportEventParticipantStatus.WITHDRAWN });
        await w.enter(other, await w.participant(league.id, 'Elsewhere'));
        const bySeed = await w.events.findReleaseFacts({ id: event, sportLeagueId: league.id, pairsBySeed: true, format: null });
        expect({ rounds: bySeed.scheduledRoundCount, unseeded: bySeed.unseededParticipantCount, seats: bySeed.emptySeatCount, formatScored: bySeed.formatScored })
          .toEqual({ rounds: 3, unseeded: 1, seats: null, formatScored: null });
        const unpaired = await w.events.findReleaseFacts({ id: event, sportLeagueId: league.id, pairsBySeed: false, format: null });
        expect(unpaired.unseededParticipantCount).toBe(0);
      });
    });

    describe('SportEventRepository.findAutoReleaseCandidates', () => {
      it('answers the drafts of synced, switched-on leagues that release on their own with a slot to start by the horizon, by id', async () => {
        const w = world();
        const synced = await w.sportLeague({ autoReleaseDays: 7 });
        const handOnly = await w.sportLeague();
        const off = await w.sportLeague({ isActive: false, autoReleaseDays: 7 });
        const due = [
          await w.event(synced, { startsAt: at(3), status: SportEventStatus.DRAFT }),
          await w.event(synced, { startsAt: at(5), status: SportEventStatus.DRAFT }),
        ];
        const notDue = [
          await w.event(synced, { startsAt: at(30), status: SportEventStatus.DRAFT }),
          await w.event(synced, { startsAt: at(4) }),
          await w.event(synced, { startsAt: at(4), status: SportEventStatus.DRAFT, testEvent: true }),
          await w.event(synced, { startsAt: at(-1), status: SportEventStatus.DRAFT, slotStatus: SeasonSlotStatus.IN_PROGRESS }),
          await w.event(handOnly, { startsAt: at(4), status: SportEventStatus.DRAFT }),
          await w.event(off, { startsAt: at(4), status: SportEventStatus.DRAFT }),
        ];
        const mine = [...due, ...notDue];
        const found = (await w.events.findAutoReleaseCandidates(NOW, at(7))).filter((candidate) => mine.includes(candidate.id));
        expect(found.map((candidate) => candidate.id)).toEqual([...due].sort(byText));
        expect(found.map(({ syncProviderCode, autoReleaseDaysBeforeStart }) => ({ syncProviderCode, autoReleaseDaysBeforeStart }))).toEqual([
          { syncProviderCode: SOURCE, autoReleaseDaysBeforeStart: 7 },
          { syncProviderCode: SOURCE, autoReleaseDaysBeforeStart: 7 },
        ]);
      });
    });
  },
);
