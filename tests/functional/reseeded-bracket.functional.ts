import { deleteTestSportLeagues } from '../support/test-slots';
import {
  addEventParticipants,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createParticipant,
  getEventBracket,
  listEventParticipants,
  loadEventBracket,
  proposeEventRoundMatchups,
  recordEventMatchResult,
  getEvent,
  releaseEvent,
  setEventRoundMatchups,
} from '@poolmaster/shared/generated/hey-api';
import { isAtPlace, type MatchPlace, MatchStatus, ParticipantStandingStatus, Sport } from '@poolmaster/shared/domain';
import { SportEventBracketResponseSchema, SportEventRoundMatchupsResponseSchema } from '@poolmaster/shared/dto';
import { buildRegisteredUser, promoteToRootAdmin, createTestEvent, setEventSlotsStatus } from './builders';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
} from './setup';
import { expectDefined } from '../support/expect-defined';
import { standardPricingFor } from './standard-pricing';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { sportRowKeys } from '../support/sport-rows';
import { insertTestEventSeedGroup, insertTestSportLeague } from '../support/test-sport-league';
import type { SportEventRoundMatchDto } from '@poolmaster/shared/dto/bracket.dto';
import { bracketMatch, dtoSideTeam, matchup, matchupTeams, resultBody } from '../support/match-requests';
import { setFieldRows } from './field-rows';
import { tierSetSlotPath } from './tier-set-slot';
import { MatchSide } from '../support/match-sides';

// A reseeded bracket end to end over HTTP (#722), shaped like one NFL conference: seven seeds, the
// 1 seed on a bye, Wild Card games that link nowhere, a Divisional round the admin places by seed,
// and a conference final fed by links. The server proposes the reseed, the admin sets it, and the
// results then run to a champion. A Wild Card correction moves the team it placed until that
// team's next game is played. The league's bracket rule cannot change while the bracket is loaded.

const RUN = `reseed-${Date.now()}`;
const SEEDS = [1, 2, 3, 4, 5, 6, 7] as const;

const created = {
  sportEventIds: new Set<string>(),
  participantIds: new Set<string>(),
  sportLeagueIds: new Set<string>(),
};

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  if (eventIds.length) {
    await db.sportEventRoundMatch.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventParticipantStanding.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventSlotParticipantValuation.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventParticipant.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: eventIds } } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  if (created.participantIds.size) {
    await db.participant.deleteMany({ where: { id: { in: [...created.participantIds] } } });
  }
  if (created.sportLeagueIds.size) {
    await deleteTestSportLeagues(db, [...created.sportLeagueIds]);
  }
}

afterAll(async () => {
  await cleanupFunctionalData();
  await cleanup();
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: Reseeded bracket', () => {
  it('places the Divisional round by seed after Wild Card weekend, moves a placed team when its result is corrected, and crowns the conference champion', async () => {
    // The migration's reference row, restored in case an earlier suite cleared the sports table.
    await getFunctionalPrisma().sport.upsert({
      where: { sport: Sport.BASKETBALL },
      create: { sport: Sport.BASKETBALL, ...sportRowKeys(Sport.BASKETBALL) },
      update: {},
    });
    const admin = await buildRegisteredUser({ displayName: 'Playoff Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    // --- A league, and a playoff whose Divisional round's slot reseeds ---------------------------
    const league = await insertTestSportLeague(getFunctionalPrisma(), { sport: Sport.BASKETBALL, name: `Gridiron Conference ${RUN}` });
    const sportLeagueId = league.id;
    created.sportLeagueIds.add(sportLeagueId);
    const playoff = await createTestEvent({
      client: a,
      body: {
        sportLeagueId: sportLeagueId, championshipYear: 2099, name: `Conference Playoff ${RUN}`, startDate: '2099-01-09T18:00:00.000Z',
        roundSlots: [{ slotKind: 'QUARTERFINAL', pairing: 'RESEEDED' }, { slotKind: 'SEMIFINAL' }, { slotKind: 'FINAL' }],
        autoLifecycleEnabled: false,
      },
    });
    const eventId = expectDefined(playoff.data).event.id;
    created.sportEventIds.add(eventId);
    // The conference is the competition's seed group, as a migration writes one.
    await insertTestEventSeedGroup(getFunctionalPrisma(), { sportEventId: eventId, code: 'AFC', name: 'AFC' });

    const teamIds: string[] = [];
    for (const seed of SEEDS) {
      const participant = await createParticipant({ client: a, body: { sportLeagueId, participantType: 'TEAM', name: `Seed ${seed} ${RUN}` } });
      const id = expectDefined(participant.data).participant.id;
      created.participantIds.add(id);
      teamIds.push(id);
    }
    await addEventParticipants({ client: a, path: { eventId }, body: { participantIds: teamIds } });
    await setFieldRows({
      client: a,
      path: { eventId },
      body: { rows: SEEDS.map((seed) => ({ playerName: `Seed ${seed} ${RUN}`, seedNumber: seed })) },
    });
    expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: { tierSize: 2 } })).response?.status).toBe(200);
    expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) })).response?.status).toBe(200);

    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    const seedRow = (seed: number) => expectDefined(field.find((row) => row.participant.name === `Seed ${seed} ${RUN}`)).id;
    const seedOf = (rowId: string | null) => (rowId === null ? null : expectDefined(field.find((row) => row.id === rowId)).seedNumber);
    /** The seeds on a match's home side (side 2) and away side (side 1). */
    const sidesOf = (matches: readonly SportEventRoundMatchDto[], place: MatchPlace) => {
      const match = expectDefined(matches.find((candidate) => isAtPlace(candidate, place)));
      return [seedOf(dtoSideTeam(match, 2)), seedOf(dtoSideTeam(match, 1))];
    };

    const wildCard = (matchNumber: number, home: number, away: number) => bracketMatch({
      matchNumber, roundNumber: 1, homeSportEventParticipantId: seedRow(home), awaySportEventParticipantId: seedRow(away),
      isNeutralSite: false, scheduledDate: null, advancesTo: null, seedGroupCode: 'AFC',
    });
    const loaded = await loadEventBracket({
      throwOnError: false,
      client: a,
      path: { eventId },
      body: {
        matches: [
          wildCard(1, 2, 7),
          wildCard(2, 3, 6),
          wildCard(3, 4, 5),
          // Each round numbers its games from 1 (#2161).
          bracketMatch({ matchNumber: 1, roundNumber: 2, homeSportEventParticipantId: seedRow(1), awaySportEventParticipantId: null, isNeutralSite: false, scheduledDate: null, advancesTo: { roundNumber: 3, matchNumber: 1, side: MatchSide.HOME }, seedGroupCode: 'AFC' }),
          bracketMatch({ matchNumber: 2, roundNumber: 2, homeSportEventParticipantId: null, awaySportEventParticipantId: null, isNeutralSite: false, scheduledDate: null, advancesTo: { roundNumber: 3, matchNumber: 1, side: MatchSide.AWAY }, seedGroupCode: 'AFC' }),
          bracketMatch({ matchNumber: 1, roundNumber: 3, homeSportEventParticipantId: null, awaySportEventParticipantId: null, isNeutralSite: false, scheduledDate: null, advancesTo: null, seedGroupCode: 'AFC' }),
        ],
      },
    });
    expect([loaded.error, loaded.data?.matches.map((match) => match.seedGroupCode)]).toEqual([undefined, ['AFC', 'AFC', 'AFC', 'AFC', 'AFC', 'AFC']]);

    // A draft is placed through the bracket itself, not by reseeding.
    expectFunctionalError(await proposeEventRoundMatchups({ throwOnError: false, client: a, path: { eventId, roundNumber: 2 } }), { status: 409, code: 'SPORT_EVENT_NOT_RELEASED' });
    // The Divisional round waits on its teams, and release lets it.
    const released = await releaseEvent({ throwOnError: false, client: a, path: { eventId } });
    expect([released.error, (await getEvent({ client: a, path: { eventId } })).data.event.status]).toEqual([undefined, 'SCHEDULED']);
    expect((await setEventSlotsStatus(a, eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');

    // --- What reseeding refuses -----------------------------------------------------------------
    expectFunctionalError(await proposeEventRoundMatchups({ throwOnError: false, client: a, path: { eventId, roundNumber: 2 } }), { status: 409, code: 'BRACKET_ROUND_NOT_FINISHED' });
    expectFunctionalError(await proposeEventRoundMatchups({ throwOnError: false, client: a, path: { eventId, roundNumber: 3 } }), { status: 422, code: 'BRACKET_NOT_RESEEDED' });

    // --- Wild Card weekend: the 7 upsets the 2, the 3 and the 5 win -------------------------------
    await recordEventMatchResult({ client: a, path: { eventId, roundNumber: 1, matchNumber: 1 }, body: resultBody({ winnerSide: MatchSide.AWAY, homeScore: 17, awayScore: 24 }) });
    await recordEventMatchResult({ client: a, path: { eventId, roundNumber: 1, matchNumber: 2 }, body: resultBody({ winnerSide: MatchSide.HOME, homeScore: 31, awayScore: 10 }) });
    const weekend = await recordEventMatchResult({ client: a, path: { eventId, roundNumber: 1, matchNumber: 3 }, body: resultBody({ winnerSide: MatchSide.AWAY, homeScore: 20, awayScore: 23 }) });
    // No winner moves on by itself: each still waits to be placed.
    expect([sidesOf(expectDefined(weekend.data).matches, { roundNumber: 2, matchNumber: 1 }), sidesOf(expectDefined(weekend.data).matches, { roundNumber: 2, matchNumber: 2 })]).toEqual([[1, null], [null, null]]);

    // --- The reseed: the 1 hosts the 7, the 3 hosts the 5 ----------------------------------------
    const proposal = expectMatchesSchema(SportEventRoundMatchupsResponseSchema, (await proposeEventRoundMatchups({ client: a, path: { eventId, roundNumber: 2 } })).data).matches;
    expect(proposal.map(matchupTeams).map((teams) => [teams.matchNumber, seedOf(teams.homeSportEventParticipantId ?? null), seedOf(teams.awaySportEventParticipantId ?? null)])).toEqual([
      [1, 1, 7],
      [2, 3, 5],
    ]);
    expectFunctionalError(
      await setEventRoundMatchups({
        throwOnError: false,
        client: a,
        path: { eventId, roundNumber: 2 },
        body: { matches: [
          matchup({ matchNumber: 1, homeSportEventParticipantId: seedRow(3), awaySportEventParticipantId: seedRow(7) }),
          matchup({ matchNumber: 2, homeSportEventParticipantId: seedRow(1), awaySportEventParticipantId: seedRow(5) }),
        ] },
      }),
      { status: 422, code: 'BRACKET_INVALID' },
    );
    const placed = await setEventRoundMatchups({ client: a, path: { eventId, roundNumber: 2 }, body: { matches: proposal } });
    const placedMatches = expectMatchesSchema(SportEventBracketResponseSchema, placed.data).matches;
    expect([sidesOf(placedMatches, { roundNumber: 2, matchNumber: 1 }), sidesOf(placedMatches, { roundNumber: 2, matchNumber: 2 })]).toEqual([[1, 7], [3, 5]]);

    // The 6 had won after all: it takes the 3's place.
    const corrected = await recordEventMatchResult({ client: a, path: { eventId, roundNumber: 1, matchNumber: 2 }, body: resultBody({ winnerSide: MatchSide.AWAY, homeScore: 10, awayScore: 13 }) });
    expect(sidesOf(expectDefined(corrected.data).matches, { roundNumber: 2, matchNumber: 2 })).toEqual([6, 5]);

    // --- The Divisional round is played, which locks Wild Card weekend and the reseed -------------
    await recordEventMatchResult({ client: a, path: { eventId, roundNumber: 2, matchNumber: 1 }, body: resultBody({ winnerSide: MatchSide.HOME, homeScore: 27, awayScore: 14 }) });
    await recordEventMatchResult({ client: a, path: { eventId, roundNumber: 2, matchNumber: 2 }, body: resultBody({ winnerSide: MatchSide.AWAY, homeScore: 16, awayScore: 19 }) });
    expectFunctionalError(
      await recordEventMatchResult({ throwOnError: false, client: a, path: { eventId, roundNumber: 1, matchNumber: 2 }, body: resultBody({ winnerSide: MatchSide.HOME, homeScore: 31, awayScore: 10 }) }),
      { status: 409, code: 'SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED' },
    );
    expectFunctionalError(
      await setEventRoundMatchups({ throwOnError: false, client: a, path: { eventId, roundNumber: 2 }, body: { matches: proposal } }),
      { status: 409, code: 'BRACKET_ROUND_ALREADY_PLAYED' },
    );

    // --- The conference final, fed by links ------------------------------------------------------
    const bracket = expectDefined((await getEventBracket({ client: a, path: { eventId } })).data).matches;
    expect(sidesOf(bracket, { roundNumber: 3, matchNumber: 1 })).toEqual([1, 5]);
    const final = await recordEventMatchResult({ client: a, path: { eventId, roundNumber: 3, matchNumber: 1 }, body: resultBody({ winnerSide: MatchSide.AWAY, homeScore: 20, awayScore: 23 }) });
    expect(expectDefined(final.data).matches.find((match) => isAtPlace(match, { roundNumber: 3, matchNumber: 1 }))?.status).toBe(MatchStatus.COMPLETED);

    const standings = await getFunctionalPrisma().sportEventParticipantStanding.findMany({ where: { sportEventParticipant: { sportEventId: eventId } } });
    const standingOf = (seed: number) => expectDefined(standings.find((row) => row.sportEventParticipantId === seedRow(seed)));
    expect([standingOf(5).position, standingOf(5).status]).toEqual([1, ParticipantStandingStatus.COMPLETE]);
    expect([standingOf(1).position, standingOf(1).status]).toEqual([2, ParticipantStandingStatus.ELIMINATED]);
  });
});
