/**
 * The sport catalog's and events' contract: the sport, sport league, participant, provider mapping,
 * profile and event reads and writes of the in-memory sport events store, the same cases against
 * their Prisma adapters (rules/testing-rules.md §2 *In-memory fakes*). A read across every league
 * (a sport's events) is asserted on the case's rows.
 */
import { randomUUID } from 'node:crypto';
import { newEventIds } from '../../support/sport-event-rows';
import { EventGrouping, unheldFactsWriteOf, MatchFormat, ProviderCode, ScoringFamily, SeasonSlotStatus, Sport, SportEventParticipantStatus, SportEventStatus } from '@poolmaster/shared/domain';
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

    describe('SportRepository.findBySport', () => {
      it('answers the row of the sport it names, the one its sport leagues hang from', async () => {
        const w = world();
        const league = await w.sportLeague();
        const golf = await w.sports.findBySport(Sport.GOLF);
        expect([golf?.id, golf?.sport]).toEqual([league.sportId, Sport.GOLF]);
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

    describe('SportLeagueParticipantRepository.findByIds', () => {
      it('answers the participants named, by name, leaving out one not named and an unknown id', async () => {
        const w = world();
        const league = await w.sportLeague();
        const zed = await w.participant(league.id, 'Zed Player');
        const amy = await w.participant(league.id, 'Amy Player');
        await w.participant(league.id, 'Bob Player');
        expect(ids(await w.participants.findByIds([zed, amy, randomUUID()]))).toEqual([amy, zed]);
      });
    });

    describe('SportLeagueParticipantRepository.findBySportLeague', () => {
      it('answers the league\'s participants best rank first and unranked by name, never another league\'s', async () => {
        const w = world();
        const league = await w.sportLeague();
        const other = await w.sportLeague();
        const unranked = await w.participant(league.id, 'Zed Player');
        const second = await w.participant(league.id, 'Bob Player', { ranking: 2 });
        const first = await w.participant(league.id, 'Amy Player', { ranking: 1 });
        const alsoUnranked = await w.participant(league.id, 'Cal Player');
        await w.participant(other.id, 'Elsewhere Player');
        expect(ids(await w.participants.findBySportLeague(league.id))).toEqual([first, second, alsoUnranked, unranked]);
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

    describe('PlatformPricingProfileRepository.exists', () => {
      it('says a stored pricing profile exists, and that an id no profile has does not', async () => {
        const w = world();
        const league = await w.sportLeague();
        const named = (await w.sportLeagues.findById(league.id))?.platformPricingProfileId ?? '';
        expect(await w.pricingProfiles.exists(named)).toBe(true);
        expect(await w.pricingProfiles.exists(randomUUID())).toBe(false);
      });
    });

    describe('SportLeagueParticipantProviderMappingRepository.findByParticipant', () => {
      it('answers every mapping of the participant named, not another participant\'s', async () => {
        const w = world();
        const league = await w.sportLeague();
        const amy = await w.participant(league.id, 'Amy');
        const bob = await w.participant(league.id, 'Bob');
        await w.mappings.bind(binding(amy, league.id, 'A-1'));
        await w.mappings.bind(binding(amy, league.id, 'A-2'));
        await w.mappings.bind(binding(bob, league.id, 'B-1'));
        const found = await w.mappings.findByParticipant(amy);
        expect(found.map((row) => row.externalId).sort(byText)).toEqual(['A-1', 'A-2']);
      });
    });

    describe('SportLeagueParticipantProviderMappingRepository.findByProviderExternalIds', () => {
      it('[by-event] answers the mappings of the feed ids named in the event\'s league, not the same feed id in another league nor an unnamed id', async () => {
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

    describe('SportLeagueParticipantProviderMappingRepository.findProvider', () => {
      it('answers the Provider row of the id named with its code, and none for an id no row has', async () => {
        const w = world();
        const row = TEST_PROVIDER_ROWS.POOLMASTER;
        expect(await w.mappings.findProvider(row.id)).toEqual({ id: row.id, code: ProviderCode.POOLMASTER });
        expect(await w.mappings.findProvider(randomUUID())).toBeNull();
      });
    });

    describe('SportLeagueParticipantProviderMappingRepository.bind', () => {
      it('moves a feed id already bound in the league to the participant now named, keeping the one mapping row', async () => {
        const w = world();
        const league = await w.sportLeague();
        const amy = await w.participant(league.id, 'Amy');
        const bob = await w.participant(league.id, 'Bob');
        const first = await w.mappings.bind(binding(amy, league.id, 'Z-1'));
        const moved = await w.mappings.bind(binding(bob, league.id, 'Z-1'));
        expect({ id: moved?.id, participantId: moved?.participantId, providerName: moved?.providerName }).toEqual({ id: first?.id, participantId: bob, providerName: TEST_PROVIDER_ROWS.BALLDONTLIE.name });
        expect(await w.mappings.findByParticipant(amy)).toEqual([]);
        expect((await w.mappings.findByParticipant(bob)).map((row) => row.externalId)).toEqual(['Z-1']);
      });

      it('answers null for a provider id no provider has, binding nothing', async () => {
        const w = world();
        const league = await w.sportLeague();
        const amy = await w.participant(league.id, 'Amy');
        expect(await w.mappings.bind({ ...binding(amy, league.id, 'Q-1'), providerId: randomUUID() })).toBeNull();
        expect(await w.mappings.findByParticipant(amy)).toEqual([]);
      });
    });

    describe('SportEventRepository.existsById', () => {
      it('answers whether there is an event with the id, a draft too', async () => {
        const w = world();
        const league = await w.sportLeague();
        const draft = await w.event(league, { startsAt: at(5), status: SportEventStatus.DRAFT });
        expect(await w.events.existsById(draft)).toBe(true);
        expect(await w.events.existsById(randomUUID())).toBe(false);
      });
    });

    describe('SportEventRepository.findRowById', () => {
      it('answers the event\'s own row, a fact not stored as null, and null for an id no event has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { name: 'The Open', startsAt: at(5) });
        const found = await w.events.findRowById(event);
        expect({ id: found?.id, name: found?.name, venue: found?.venue, sportLeagueId: found?.sportLeagueId, status: found?.status, startDate: found?.startDate }).toEqual({ id: event, name: 'The Open', venue: null, sportLeagueId: league.id, status: SportEventStatus.SCHEDULED, startDate: at(5) });
        expect(await w.events.findRowById(randomUUID())).toBeNull();
      });
    });

    describe('SportEventRepository.findScoringFamily', () => {
      it('answers the event\'s scoring family, and null for an id no event has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { name: 'The Open', startsAt: at(5) });
        const found = await w.events.findScoringFamily(event);
        expect({ id: found?.id, scoringFamily: found?.scoringFamily }).toEqual({ id: event, scoringFamily: ScoringFamily.STROKE_PLAY });
        expect(await w.events.findScoringFamily(randomUUID())).toBeNull();
      });
    });

    describe('SportEventRepository.findWithMatchFormats', () => {
      it('answers the event\'s own row with its slots\' match formats, and null for an id no event has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { name: 'The Open', startsAt: at(5) });
        const found = await w.events.findWithMatchFormats(event);
        expect({ id: found?.id, status: found?.status, matchFormats: found?.slotDefinitions.map((slot) => slot.matchFormat) }).toEqual({ id: event, status: SportEventStatus.SCHEDULED, matchFormats: [MatchFormat.FIELD] });
        expect(await w.events.findWithMatchFormats(randomUUID())).toBeNull();
      });
    });

    describe('SportEventRepository.findPlay', () => {
      it('answers the event\'s own row, scoring family and slots, and null for an id no event has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { name: 'The Open', startsAt: at(5) });
        const found = await w.events.findPlay(event);
        expect({ id: found?.id, autoLifecycleEnabled: found?.autoLifecycleEnabled, scoringFamily: found?.scoringFamily, matchFormats: found?.slotDefinitions.map((slot) => slot.matchFormat) }).toEqual({ id: event, autoLifecycleEnabled: true, scoringFamily: ScoringFamily.STROKE_PLAY, matchFormats: [MatchFormat.FIELD] });
        expect(await w.events.findPlay(randomUUID())).toBeNull();
      });
    });

    describe('SportEventRepository.findSport', () => {
      it('answers the sport of the event\'s league, and null for an id no event has', async () => {
        const w = world();
        const event = await w.event(await w.sportLeague(), { startsAt: at(5) });
        expect(await w.events.findSport(event)).toBe(Sport.GOLF);
        expect(await w.events.findSport(randomUUID())).toBeNull();
      });
    });

    describe('SportEventRepository.findSlotsInPlayOrder', () => {
      it('answers the event\'s slots as its play reads them, and none for an id no event has', async () => {
        const w = world();
        const event = await w.event(await w.sportLeague(), { startsAt: at(5) });
        const play = await w.events.findPlay(event);
        const slots = await w.events.findSlotsInPlayOrder(event);
        expect(slots.map((slot) => slot.matchFormat)).toEqual([MatchFormat.FIELD]);
        expect(slots.map((slot) => slot.id)).toEqual(play?.slotDefinitions.map((slot) => slot.id));
        expect(await w.events.findSlotsInPlayOrder(randomUUID())).toEqual([]);
      });
    });

    describe('SportEventRepository.findFeedReference', () => {
      it('answers the event\'s sport, league and ids at its providers, and null for an id no event has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5) });
        await w.mapEvent(event, 'FR-1');
        const found = await w.events.findFeedReference(event);
        expect({ id: found?.id, sport: found?.sport, sportLeagueId: found?.sportLeagueId, refs: found?.providerMappings.map((mapping) => mapping.externalId), kinds: found?.kindSyncProviders })
          .toEqual({ id: event, sport: Sport.GOLF, sportLeagueId: league.id, refs: ['FR-1'], kinds: [] });
        expect(await w.events.findFeedReference(randomUUID())).toBeNull();
      });
    });

    describe('SportEventRepository.findNames', () => {
      it('answers each event\'s name and its sport league, leaving out one not named and an unknown id', async () => {
        const w = world();
        const [league, other] = [await w.sportLeague(), await w.sportLeague()];
        const first = await w.event(league, { name: 'The Open', startsAt: at(5) });
        const second = await w.event(other, { name: 'The Classic', startsAt: at(12) });
        await w.event(league, { startsAt: at(19) });
        const found = await w.events.findNames([second, first, randomUUID()]);
        expect(new Map(found.map(({ id, name, sportLeagueId }) => [id, { name, sportLeagueId }])))
          .toEqual(new Map([[first, { name: 'The Open', sportLeagueId: league.id }], [second, { name: 'The Classic', sportLeagueId: other.id }]]));
        expect(await w.events.findNames([])).toEqual([]);
      });
    });

    describe('SportEventRepository.findSyncDetail', () => {
      it('answers the event\'s ids at its providers, and null for an id no event has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5) });
        await w.mapEvent(event, 'SD-1');
        const found = await w.events.findSyncDetail(event);
        expect({ id: found?.id, status: found?.status, refs: found?.providerMappings.map((mapping) => mapping.externalId), kinds: found?.kindSyncProviders }).toEqual({ id: event, status: SportEventStatus.SCHEDULED, refs: ['SD-1'], kinds: [] });
        expect(await w.events.findSyncDetail(randomUUID())).toBeNull();
      });
    });

    describe('SportEventRepository.findBracketSyncTarget', () => {
      it('answers the event\'s ids at its providers with how many rounds it has, and null for an id no event has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5) });
        await w.mapEvent(event, 'BT-1');
        await w.roundsOn(event, 2);
        const found = await w.events.findBracketSyncTarget(event);
        expect({ id: found?.id, refs: found?.providerMappings.map((mapping) => mapping.externalId), roundCount: found?.roundCount }).toEqual({ id: event, refs: ['BT-1'], roundCount: 2 });
        expect(await w.events.findBracketSyncTarget(randomUUID())).toBeNull();
      });
    });

    describe('SportEventRepository.findDraftToWarn', () => {
      it('answers a draft with its league\'s time zone, and null for a released event and an id no event has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const draft = await w.event(league, { name: 'The Open', startsAt: at(5), status: SportEventStatus.DRAFT });
        const released = await w.event(league, { startsAt: at(12) });
        const found = await w.events.findDraftToWarn(draft);
        expect({ id: found?.id, name: found?.name, timeZone: found?.timeZone }).toEqual({ id: draft, name: 'The Open', timeZone: 'UTC' });
        expect(await w.events.findDraftToWarn(released)).toBeNull();
        expect(await w.events.findDraftToWarn(randomUUID())).toBeNull();
      });
    });

    describe('SportEventRepository.findRowsByIds', () => {
      it('answers the events named, leaving out one not named and an unknown id', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await w.event(league, { startsAt: at(5) });
        const second = await w.event(league, { startsAt: at(12) });
        await w.event(league, { startsAt: at(19) });
        const asked = [second, first, randomUUID()];
        expect(ids(await w.events.findRowsByIds(asked)).sort(byText)).toEqual([first, second].sort(byText));
        expect(await w.events.findRowsByIds([])).toEqual([]);
      });
    });

    describe('SportEventRepository.findAllWithMatchFormats', () => {
      it('answers the events named, leaving out one not named and an unknown id', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await w.event(league, { startsAt: at(5) });
        const second = await w.event(league, { startsAt: at(12) });
        await w.event(league, { startsAt: at(19) });
        const asked = [second, first, randomUUID()];
        expect(ids(await w.events.findAllWithMatchFormats(asked)).sort(byText)).toEqual([first, second].sort(byText));
        expect(await w.events.findAllWithMatchFormats([])).toEqual([]);
      });
    });

    describe('SportEventRepository.findPlays', () => {
      it('answers the events named, leaving out one not named and an unknown id', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await w.event(league, { startsAt: at(5) });
        const second = await w.event(league, { startsAt: at(12) });
        await w.event(league, { startsAt: at(19) });
        const asked = [second, first, randomUUID()];
        expect(ids(await w.events.findPlays(asked)).sort(byText)).toEqual([first, second].sort(byText));
        expect(await w.events.findPlays([])).toEqual([]);
      });
    });

    describe('SportEventRepository.findNoticeEvents', () => {
      it('answers the events named with their sport league\'s name, leaving out one not named and an unknown id', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await w.event(league, { startsAt: at(5) });
        const second = await w.event(league, { startsAt: at(12) });
        await w.event(league, { startsAt: at(19) });
        const asked = [second, first, randomUUID()];
        const found = await w.events.findNoticeEvents(asked);
        expect(ids(found).sort(byText)).toEqual([first, second].sort(byText));
        const leagueName = (await w.sportLeagues.findById(league.id))?.name;
        expect(found.map((event) => event.sportLeagueName)).toEqual([leagueName, leagueName]);
        expect(await w.events.findNoticeEvents([])).toEqual([]);
      });
    });

    describe('SportEventRepository.findContestEvents', () => {
      it('answers the events named, leaving out one not named and an unknown id', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await w.event(league, { name: 'The Open', startsAt: at(5) });
        const second = await w.event(league, { startsAt: at(12) });
        await w.event(league, { startsAt: at(19) });
        const asked = [second, first, randomUUID()];
        const found = await w.events.findContestEvents(asked);
        expect(ids(found).sort(byText)).toEqual([first, second].sort(byText));
        const open = found.find((event) => event.id === first);
        expect({ name: open?.name, sportLeagueId: open?.sportLeagueId, championshipYear: open?.championshipYear }).toEqual({ name: 'The Open', sportLeagueId: league.id, championshipYear: YEAR });
        expect(await w.events.findContestEvents([])).toEqual([]);
      });
    });

    describe('SportEventRepository.findWithRoundCounts', () => {
      it('answers the events named, leaving out one not named and an unknown id', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await w.event(league, { startsAt: at(5) });
        const second = await w.event(league, { startsAt: at(12) });
        await w.event(league, { startsAt: at(19) });
        const asked = [second, first, randomUUID()];
        expect(ids(await w.events.findWithRoundCounts(asked)).sort(byText)).toEqual([first, second].sort(byText));
        expect(await w.events.findWithRoundCounts([])).toEqual([]);
      });
    });

    describe('SportEventRepository.findSyncDetails', () => {
      it('answers the events named, leaving out one not named and an unknown id', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await w.event(league, { startsAt: at(5) });
        const second = await w.event(league, { startsAt: at(12) });
        await w.event(league, { startsAt: at(19) });
        const asked = [second, first, randomUUID()];
        expect(ids(await w.events.findSyncDetails(asked)).sort(byText)).toEqual([first, second].sort(byText));
        expect(await w.events.findSyncDetails([])).toEqual([]);
      });
    });

    describe('SportEventRepository.findSyncedByIds', () => {
      it('answers the events named, leaving out one not named and an unknown id', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await w.event(league, { startsAt: at(5) });
        const second = await w.event(league, { startsAt: at(12) });
        await w.event(league, { startsAt: at(19) });
        const asked = [second, first, randomUUID()];
        expect(ids(await w.events.findSyncedByIds(asked)).sort(byText)).toEqual([first, second].sort(byText));
        expect(await w.events.findSyncedByIds([])).toEqual([]);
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
        await w.events.writeFacts({ sportEventId: written, values: { name: 'The 153rd Open', venue: 'Royal Troon' }, enterableFacts, jobs: [] });
        await w.events.writeFacts({ sportEventId: written, values: { venue: null }, enterableFacts, jobs: [] });
        const [after, untouched] = [await w.events.findRowById(written), await w.events.findRowById(other)];
        expect([after?.name, after?.venue ?? null, untouched?.name]).toEqual(['The 153rd Open', null, 'The Other Open']);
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

    describe('SportEventRepository.findIdsFielding', () => {
      it('answers each event whose field holds any participant named, once each in id order, leaving out an event whose field holds none of them and answering none for none', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await w.event(league, { startsAt: at(5) });
        const second = await w.event(league, { startsAt: at(12) });
        const other = await w.event(league, { startsAt: at(19) });
        const ana = await w.participant(league.id, 'Ana Player');
        const bea = await w.participant(league.id, 'Bea Player');
        const cal = await w.participant(league.id, 'Cal Player');
        await w.enter(first, ana);
        await w.enter(first, bea);
        await w.enter(second, bea);
        await w.enter(other, cal);

        expect(await w.events.findIdsFielding([ana, bea, randomUUID()])).toEqual([first, second].sort(byText));
        expect(await w.events.findIdsFielding([])).toEqual([]);
      });
    });

    describe('SportEventRepository.findIdsByProviderRefs', () => {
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
        expect(await w.events.findIdsByProviderRefs(SOURCE, league.id, ['E-1', 'E-9'])).toEqual([{ id: mapped, externalId: 'E-1' }]);
        expect(await w.events.findIdsByProviderRefs(SOURCE, league.id, [])).toEqual([]);
      });
    });

    describe('SportEventRepository.findSyncedByProviderRefs', () => {
      it('answers the league\'s events the provider knows by the ids named, each with that id, not another league\'s event with the same id', async () => {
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
        expect((await w.events.findSyncedByProviderRefs(SOURCE, league.id, ['E-1', 'E-9'])).map(({ id, externalId }) => ({ id, externalId }))).toEqual([{ id: mapped, externalId: 'E-1' }]);
        expect(await w.events.findSyncedByProviderRefs(SOURCE, league.id, [])).toEqual([]);
      });
    });

    describe('SportEventRepository.findIdsAtProviderId', () => {
      it('answers the id and status of each of the league\'s events the provider names by the id, by start, not another league\'s event with the same id, and none for an id nothing has', async () => {
        const w = world();
        const league = await w.sportLeague();
        const other = await w.sportLeague();
        const later = await w.event(league, { startsAt: at(9), status: SportEventStatus.DRAFT });
        const sooner = await w.event(league, { startsAt: at(5), status: SportEventStatus.SCHEDULED });
        const unnamed = await w.event(league, { startsAt: at(12) });
        const elsewhere = await w.event(other, { startsAt: at(5) });
        // One id can name several events, one per competition its games reach (#2154).
        await w.mapEvent(later, 'E-1');
        await w.mapEvent(sooner, 'E-1');
        await w.mapEvent(unnamed, 'E-2');
        await w.mapEvent(elsewhere, 'E-1');
        expect(await w.events.findIdsAtProviderId(SOURCE, league.id, 'E-1')).toEqual([
          { id: sooner, status: SportEventStatus.SCHEDULED },
          { id: later, status: SportEventStatus.DRAFT },
        ]);
        expect(await w.events.findIdsAtProviderId(SOURCE, league.id, 'E-9')).toEqual([]);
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
        expect((await w.events.findSyncDetail(named))?.providerMappings).toEqual([]);
        expect((await w.events.findSyncDetail(kept))?.providerMappings.map((mapping) => mapping.externalId)).toEqual(['D-2']);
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

    describe('SportEventRepository.createMany', () => {
      it('creates the events in one insert, answering them in the order given', async () => {
        const w = world();
        const league = await w.sportLeague();
        const first = await w.event(league, { name: 'First', startsAt: at(5) });
        const second = await w.event(league, { name: 'Second', startsAt: at(12) });
        expect((await w.events.findRowsByIds([first, second])).map((event) => event.name ?? '').sort(byText)).toEqual(['First', 'Second']);
        expect(await w.events.createMany([], newEventIds(0))).toEqual([]);
      });
    });

    describe('SportEventRepository.edit', () => {
      it('writes the fields given, leaves the rest, and touches no other event', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { name: 'Before', startsAt: at(5) });
        const other = await w.event(league, { name: 'Other', startsAt: at(12) });
        await w.events.edit(event, { name: 'After', venue: 'Augusta', autoLifecycleEnabled: false });
        const updated = await w.events.findRowById(event);
        expect({ name: updated?.name, venue: updated?.venue, autoLifecycleEnabled: updated?.autoLifecycleEnabled, status: updated?.status }).toEqual({ name: 'After', venue: 'Augusta', autoLifecycleEnabled: false, status: SportEventStatus.SCHEDULED });
        expect((await w.events.findRowById(other))?.name).toBe('Other');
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
        expect((await w.events.findRowById(event))?.status).toBe(SportEventStatus.SCHEDULED);
        await expect(w.events.moveStatus([event], release)).resolves.toEqual([]);
        expect((await w.events.findRowById(other))?.status).toBe(SportEventStatus.DRAFT);
        await expect(w.events.moveStatus([randomUUID()], release)).resolves.toEqual([]);
      });

      it('writes the end date given with the move', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(-5), status: SportEventStatus.IN_PROGRESS });
        await w.events.moveStatus([event], { from: [SportEventStatus.IN_PROGRESS], to: SportEventStatus.COMPLETED, endDate: at(-1) });
        expect((await w.events.findRowById(event))?.endDate).toEqual(at(-1));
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
        await w.events.delete(event, []);
        expect(await w.events.findRowById(event)).toBeNull();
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
      it('reads no seats for an event whose slots have none, its rounds counted by its own read and never another event\'s', async () => {
        const w = world();
        const league = await w.sportLeague();
        const event = await w.event(league, { startsAt: at(5) });
        const other = await w.event(league, { startsAt: at(12) });
        await w.roundsOn(event, 3);
        await w.roundsOn(other, 1);
        await w.enter(event, await w.participant(league.id, 'Entered'));
        await w.enter(other, await w.participant(league.id, 'Elsewhere'));
        const facts = await w.events.findReleaseFacts({ id: event, sportLeagueId: league.id, format: null });
        const [own] = await w.events.findWithRoundCounts([event]);
        expect({ rounds: own.roundCount, seats: facts.emptySeatCount, formatScored: facts.formatScored })
          .toEqual({ rounds: 3, seats: null, formatScored: null });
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
