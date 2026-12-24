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
  listProviderSyncFindings,
  releaseEvent,
  setEventRoundMatchups,
} from '@poolmaster/contract/sdk';
import { HomeAway, isAtPlace, MatchSideOutcome, type MatchPlace, MatchStatus, ParticipantStandingStatus, ProviderSyncFindingKind, ProviderSyncFindingReason, ProviderSyncFindingStatus, Sport } from '@poolmaster/shared/domain';
import { ProviderSyncFindingListResponseSchema, SportEventBracketResponseSchema, SportEventRoundMatchupsResponseSchema } from '@poolmaster/shared/dto';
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
import { AWAY_SIDE, HOME_SIDE, MatchSide } from '../support/match-sides';

import { deleteTestDataLeagues } from '../support/test-data-league';
import { loadedKnockout } from './loaded-knockout';

// A reseeded bracket end to end over HTTP (#722), shaped like one NFL conference: seven seeds, the
// 1 seed on a bye, Wild Card games that link nowhere, a Divisional round placed by seed, and a
// conference final fed by links. It is loaded from test data documents into a league of its own
// (#3290), and its results come as the feed's scores: the server proposes the reseed, the feed's
// Divisional games are placed as it pairs them, and the results then run to a champion. A Wild
// Card correction moves the team it placed until that team's next game is played.
//
// The second test is the hand-built playoff of the routes that slice D2 of #3290 deletes
// (`createEvent`, `addEventParticipants`, `loadEventBracket`, `setEventRoundMatchups`,
// `recordEventMatchResult`). It holds the refusals only those routes reach, which the API's
// refusal check needs while they exist (409 BRACKET_ROUND_ALREADY_PLAYED has no other API test),
// and it goes with those routes, as bracket-seats.functional's `setSeasonTeams` test does. Each of
// its refusals has its service's own test, which stays: setting a round the reseed does not pair
// (422 BRACKET_INVALID, tests/unit/core-api/sport-event-bracket-service.test.ts), setting one already
// played (409 BRACKET_ROUND_ALREADY_PLAYED, tests/unit/core-api/bracket-reseed.test.ts), and a
// hand-entered winner once the next game has a result (409 SPORT_EVENT_ROUND_MATCH_RESULT_LOCKED,
// tests/unit/core-api/match-result-service.test.ts). The feed's late correction is refused by the
// same check, and in the first test leaves the stored result as it stood and raises a finding.

const RUN = `reseed-${Date.now()}`;
const at = (roundNumber: number, matchNumber: number): MatchPlace => ({ roundNumber, matchNumber });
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
  await deleteTestDataLeagues(getFunctionalPrisma());
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: Reseeded bracket', () => {
  it('places the Divisional round by seed after Wild Card weekend, moves a placed team when its result is corrected, and crowns the conference champion', async () => {
    // --- A league, and a playoff whose Divisional round's slot reseeds ---------------------------
    // The conference is the competition's seed group, as a migration writes one.
    const { admin: a, eventId, row, seedOf, play, pair } = await loadedKnockout({
      run: RUN,
      label: 'Gridiron',
      seeds: [1, 2, 3, 4, 5, 6, 7],
      tierSize: 2,
      seedGroupCode: 'AFC',
      rounds: [
        { slotKind: 'QUARTERFINAL', pairing: 'RESEEDED', seats: [[2, 1, HOME_SIDE], [7, 1, AWAY_SIDE], [3, 2, HOME_SIDE], [6, 2, AWAY_SIDE], [4, 3, HOME_SIDE], [5, 3, AWAY_SIDE]] },
        // The 1 seed enters the Divisional round on a bye: its seat names no game, and the reseed places it.
        { slotKind: 'SEMIFINAL', seats: [[1, null, null]] },
        { slotKind: 'FINAL' },
      ],
      matches: [
        { ...at(1, 1), home: 2, away: 7, day: 0 }, { ...at(1, 2), home: 3, away: 6, day: 0 }, { ...at(1, 3), home: 4, away: 5, day: 0 },
        // As the feed paired it after Wild Card weekend: the 1 hosts the 7, the 3 the 5.
        { ...at(2, 1), home: 1, away: 7, day: 1 }, { ...at(2, 2), home: 3, away: 5, day: 1 },
        { ...at(3, 1), home: 1, away: 5, day: 2 },
      ],
      release: false,
    });
    /** The seeds on a match's home side (side 2) and away side (side 1). */
    const sidesOf = (matches: readonly SportEventRoundMatchDto[], place: MatchPlace) => {
      const match = expectDefined(matches.find((candidate) => isAtPlace(candidate, place)));
      return [seedOf(dtoSideTeam(match, 2)), seedOf(dtoSideTeam(match, 1))];
    };
    /** The seeds at home and away in a match's Game 1, as the feed states where each plays. */
    const hostsOf = (matches: readonly SportEventRoundMatchDto[], place: MatchPlace) => {
      const match = expectDefined(matches.find((candidate) => isAtPlace(candidate, place)));
      const sideAt = (homeAway: HomeAway) => expectDefined(match.games[0]?.sideResults.find((result) => result.homeAway === homeAway)).sideNumber;
      return [seedOf(dtoSideTeam(match, sideAt(HomeAway.HOME))), seedOf(dtoSideTeam(match, sideAt(HomeAway.AWAY)))];
    };
    /** The seed of a match's winner. */
    const winnerOf = (matches: readonly SportEventRoundMatchDto[], place: MatchPlace) => {
      const match = expectDefined(matches.find((candidate) => isAtPlace(candidate, place)));
      return seedOf(expectDefined(match.sides.find((side) => side.outcome === MatchSideOutcome.WON)).sportEventParticipantId);
    };
    const bracketNow = async () => expectMatchesSchema(SportEventBracketResponseSchema, (await getEventBracket({ client: a, path: { eventId } })).data).matches;
    // Each Wild Card game is in the conference its seats are; a seated bracket's later games are in
    // none, as tests/integration/core-api/reseeded-bye-seats.integration.ts holds for the NFL's.
    expect((await bracketNow()).map((match) => match.seedGroupCode)).toEqual(['AFC', 'AFC', 'AFC', null, null, null]);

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
    await play([{ place: at(1, 1), seed: 7, winnerScore: 24, loserScore: 17 }, { place: at(1, 2), seed: 3, winnerScore: 31, loserScore: 10 }, { place: at(1, 3), seed: 5, winnerScore: 23, loserScore: 20 }]);
    // The feed pairs the Divisional round as the reseed does, and its games are placed.
    const weekend = await bracketNow();
    expect([sidesOf(weekend, at(2, 1)), sidesOf(weekend, at(2, 2))]).toEqual([[1, 7], [3, 5]]);

    // --- The reseed: the 1 hosts the 7, the 3 hosts the 5 ----------------------------------------
    const proposal = expectMatchesSchema(SportEventRoundMatchupsResponseSchema, (await proposeEventRoundMatchups({ client: a, path: { eventId, roundNumber: 2 } })).data).matches;
    expect(proposal.map(matchupTeams).map((teams) => [teams.matchNumber, seedOf(teams.homeSportEventParticipantId ?? null), seedOf(teams.awaySportEventParticipantId ?? null)])).toEqual([
      [1, 1, 7],
      [2, 3, 5],
    ]);

    // The 6 had won after all: it takes the 3's place, and the feed pairs the 5 and the 6 again.
    pair(at(2, 2), 5, 6);
    await play([{ place: at(1, 2), seed: 6, winnerScore: 13, loserScore: 10 }]);
    expect(sidesOf(await bracketNow(), at(2, 2))).toEqual([6, 5]);

    // --- The Divisional round is played, which locks Wild Card weekend and the reseed -------------
    await play([{ place: at(2, 1), seed: 1, winnerScore: 27, loserScore: 14 }, { place: at(2, 2), seed: 5, winnerScore: 19, loserScore: 16 }]);
    // The feed's late correction back to the 3 is refused: the 6 has played its next game. The
    // Wild Card result and the 6's place stand, and the refusal is raised on that match as a
    // finding with its reason (#3833), never a log only.
    await play([{ place: at(1, 2), seed: 3, winnerScore: 31, loserScore: 10 }]);
    const played = await bracketNow();
    expect([winnerOf(played, at(1, 2)), sidesOf(played, at(2, 2))]).toEqual([6, [6, 5]]);
    const findings = expectMatchesSchema(ProviderSyncFindingListResponseSchema, (await listProviderSyncFindings({ client: a })).data).findings;
    expect(findings.filter((finding) => finding.sportEvent?.id === eventId && finding.kind === ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED).map((finding) => [finding.status, finding.reason, finding.match?.roundNumber, finding.match?.matchNumber])).toEqual([
      [ProviderSyncFindingStatus.OPEN, ProviderSyncFindingReason.RESULT_LOCKED_BY_NEXT_MATCH, 1, 2],
    ]);

    // --- The conference final, fed by links ------------------------------------------------------
    // The final's teams come by its links; its game names the 1 at home.
    expect(hostsOf(await bracketNow(), at(3, 1))).toEqual([1, 5]);
    await play([{ place: at(3, 1), seed: 5, winnerScore: 23, loserScore: 20 }]);
    expect((await bracketNow()).find((match) => isAtPlace(match, at(3, 1)))?.status).toBe(MatchStatus.COMPLETED);

    const standings = await getFunctionalPrisma().sportEventParticipantStanding.findMany({ where: { sportEventParticipant: { sportEventId: eventId } } });
    const standingOf = (seed: number) => expectDefined(standings.find((each) => each.sportEventParticipantId === row(seed)));
    expect([standingOf(5).position, standingOf(5).status]).toEqual([1, ParticipantStandingStatus.COMPLETE]);
    expect([standingOf(1).position, standingOf(1).status]).toEqual([2, ParticipantStandingStatus.ELIMINATED]);
  });

  it('through the hand reseed routes, places the Divisional round as the admin sets it, refuses a pairing the reseed does not make and one already played, and refuses a late hand correction', async () => {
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
