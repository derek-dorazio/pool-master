import { deleteTestSportLeagues } from '../support/test-slots';
import {
  getEventBracket,
  getEvent,
  releaseEvent,
  removeEventParticipant,
} from '@poolmaster/contract/sdk';
import { HomeAway, isAtPlace, MatchSideOutcome, MatchStatus, type MatchPlace } from '@poolmaster/shared/domain';
import {
  SportEventBracketResponseSchema,
} from '@poolmaster/shared/dto';
import {
  awaitEventJobsStopped,
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
} from './setup';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';

import { AWAY_SIDE, HOME_SIDE } from '../support/match-sides';
import { deleteTestDataLeagues } from '../support/test-data-league';
import { loadedKnockout } from './loaded-knockout';

// A basketball bracket end to end over HTTP (#698): a four-team tournament at a neutral site is
// loaded from test data documents into a league of its own (#3290), its bracket seated from its
// teams' seeds, and released. After release the bracket's teams are locked while a game's time can
// still move, as the feed restates its start.
//
// The second test is the hand-built tournament of the routes that slice D2 of #3290 deletes
// (`createEvent`, `addEventParticipants`, `loadEventBracket`, `updateEventBracketMatch`). It holds
// their response checks, which the contract verification gate needs while they exist, and the
// cases a loaded event cannot reach, and it goes with those routes, as bracket-seats.functional's
// `setSeasonTeams` test does. Each of its cases has its service's own test, which stays:
// - a release refused while no bracket is loaded (a loaded knockout's bracket is seated with its
//   field): tests/unit/core-api/sport-event-service.test.ts, "refuses a basketball draft whose
//   bracket is not loaded";
// - a bracket with two finals (422 BRACKET_INVALID) and a released bracket's load or side edit
//   (409 SPORT_EVENT_BRACKET_LOCKED): tests/unit/core-api/sport-event-bracket-service.test.ts;
// - a released event's seed edit (409 SPORT_EVENT_SEEDS_LOCKED; a loaded knockout's seeds come
//   from its seats, so its seed edit answers 409 SPORT_EVENT_SEEDS_FROM_SEATS first, as
//   bracket-seats.functional asserts): tests/unit/core-api/sport-event-participant-service.test.ts,
//   "refuses a seed change on a released basketball event".

const RUN = `basketball-${Date.now()}`;
const at = (roundNumber: number, matchNumber: number): MatchPlace => ({ roundNumber, matchNumber });
// Seeds, best first, of the loaded tournament: Duke 1, Houston 2, Vermont 15, Texas 16.
const SEED = { Duke: 1, Houston: 2, Vermont: 15, Texas: 16 } as const;

const created = {
  sportEventIds: new Set<string>(),
  participantIds: new Set<string>(),
  sportLeagueIds: new Set<string>(),
};

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  // The events' own jobs (a tiebreaker refresh the bracket load queued) finish first (#3555).
  await awaitEventJobsStopped(eventIds);
  if (eventIds.length) {
    await db.sportEventRoundMatch.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotParticipantValuation.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventParticipant.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: eventIds } } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  if (created.participantIds.size) {
    await db.sportLeagueParticipant.deleteMany({ where: { id: { in: [...created.participantIds] } } });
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

describe('SDK Functional: Basketball bracket', () => {
  it('seats a loaded tournament\'s bracket from its field, then locks its teams while a game\'s time can still move', async () => {
    // --- A league, a tournament in it, its field and its seated bracket -------------------------
    // Duke hosts Texas and Houston hosts Vermont in name only: both rounds are at a neutral site.
    const { admin: a, eventId, row, kickOff } = await loadedKnockout({
      run: RUN,
      label: 'Harbour',
      seeds: [SEED.Duke, SEED.Houston, SEED.Vermont, SEED.Texas],
      tierSize: 1,
      rounds: [
        { slotKind: 'SEMIFINAL', isNeutralSite: true, seats: [[SEED.Duke, 1, HOME_SIDE], [SEED.Texas, 1, AWAY_SIDE], [SEED.Houston, 2, HOME_SIDE], [SEED.Vermont, 2, AWAY_SIDE]] },
        { slotKind: 'FINAL', isNeutralSite: true },
      ],
      matches: [
        { ...at(1, 1), home: SEED.Duke, away: SEED.Texas, day: 0 },
        { ...at(1, 2), home: SEED.Houston, away: SEED.Vermont, day: 0 },
        { ...at(2, 1), home: SEED.Duke, away: SEED.Houston, day: 1 },
      ],
      release: false,
    });
    const rowOf = (name: keyof typeof SEED) => row(SEED[name]);

    // --- The bracket reads back round by round --------------------------------------------------
    const bracket = expectMatchesSchema(SportEventBracketResponseSchema, (await getEventBracket({ client: a, path: { eventId } })).data).matches;
    expect(bracket.map((match) => [match.matchNumber, match.roundNumber, match.status])).toEqual([
      [1, 1, MatchStatus.SCHEDULED], [2, 1, MatchStatus.SCHEDULED], [1, 2, MatchStatus.SCHEDULED],
    ]);
    const final = expectDefined(bracket.find((match) => isAtPlace(match, { roundNumber: 2, matchNumber: 1 })));
    // Each game's winner fills a side of the final, by side number; the final's sides wait empty.
    expect(bracket.filter((match) => match.advancesTo?.matchId === final.id).map((match) => match.advancesTo?.sideNumber ?? 0).sort((left, right) => left - right))
      .toEqual([1, 2]);
    expect(final.sides.map((side) => [side.sideNumber, side.sportEventParticipantId, side.outcome])).toEqual([[1, null, MatchSideOutcome.PENDING], [2, null, MatchSideOutcome.PENDING]]);
    expect(final.games.map((game) => [game.gameNumber, game.isFinal, game.sideResults.map((result) => result.homeAway)])).toEqual([[1, false, [HomeAway.NONE, HomeAway.NONE]]]);

    const release = await releaseEvent({ throwOnError: false, client: a, path: { eventId } });
    expect(release.error).toBeUndefined();
    expect((await getEvent({ client: a, path: { eventId } })).data.event.status).toBe('SCHEDULED');

    // --- Released: the bracket's teams are locked, a time is not ----------------------
    expectFunctionalError(
      await removeEventParticipant({ throwOnError: false, client: a, path: { eventId, sportEventParticipantId: rowOf('Vermont') } }),
      { status: 409, code: 'EVENT_PARTICIPANT_IN_BRACKET' },
    );

    // The feed restates Duke and Texas's game as started just now: the released game takes the time.
    const before = expectDefined(bracket.find((match) => isAtPlace(match, at(1, 1)))).scheduledDate;
    await kickOff([at(1, 1)]);
    const moved = expectDefined(expectMatchesSchema(SportEventBracketResponseSchema, (await getEventBracket({ client: a, path: { eventId } })).data).matches.find((match) => isAtPlace(match, at(1, 1))));
    expect(moved.scheduledDate).not.toBe(before);
    expect(Date.parse(expectDefined(moved.scheduledDate))).toBeLessThanOrEqual(Date.now());
  });

});
