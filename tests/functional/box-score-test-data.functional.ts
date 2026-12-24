import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getEventBracket, listEvents, listSportLeagues } from '@poolmaster/contract/sdk';
import type { Sport } from '@poolmaster/shared/domain';
import { LoadAction, LoadMode, LoadSubject } from '../../packages/core-api/scripts/seed-golf/load-report';
import { loadSportData } from '../../packages/core-api/scripts/seed-golf/seed-golf';
import { parseSportDataFile, SportDataContent } from '../../packages/core-api/scripts/seed-golf/sport-data-file';
import { buildRegisteredUser, promoteToRootAdmin, type RegisteredUserContext } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { withCurrentSeason } from '../support/event-edition';
import { EVERY_GAME_PLAYED, oneEventOf } from '../support/sport-test-seed';
import { deleteRunParticipants } from './season-seats';
import { putBackCurrentSeasons } from '../support/current-season';

// Every test data file that carries box scores (#2031) loads them, whatever its league: chosen by
// the property (a file whose contents name BOX_SCORES), not by name, so each league that gains
// box scores is covered as it lands. Each event with box scores is loaded played, and each of its
// Games then holds exactly the file's stat lines, every player the participant of their
// BALLDONTLIE feed id in that league.

const RUN = `box-scores-${Date.now()}`;
const SEED_DIR = join(__dirname, '../../packages/core-api/scripts/seed-golf');
/** A year no other suite loads into, so a copy never meets another suite's event. */
const SEASON = 2089;
const FEED = 'BALLDONTLIE';

interface BoxScoreEvent {
  file: string;
  sport: Sport;
  league: string;
  event: string;
}

const EVENTS: readonly BoxScoreEvent[] = readdirSync(SEED_DIR).filter((name) => name.endsWith('.json')).flatMap((name) => {
  const file = parseSportDataFile(JSON.parse(readFileSync(join(SEED_DIR, name), 'utf8')) as unknown);
  if (!file.scope.contents.includes(SportDataContent.BOX_SCORES)) return [];
  return file.sportLeagues.flatMap((league) => league.events
    .filter((event) => (event.boxScores ?? []).length > 0)
    .map((event) => ({ file: name, sport: file.scope.sport, league: league.name, event: event.name })));
});

const created = { sportEventIds: new Set<string>() };
/** Each league's current Season before this suite moved it, put back afterwards. */
const originalSeasons = new Map<string, string | null>();
let admin: RegisteredUserContext;

// A root admin's limit is per caller and per route each minute, and one file's roster can take most
// of a minute's participant creates, so each file is loaded by a root admin of its own.
beforeEach(async () => {
  admin = await buildRegisteredUser({ displayName: 'Box Score Loader' });
  await promoteToRootAdmin(admin);
});

afterAll(async () => {
  await cleanupFunctionalData();
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  // The run's players, read before its fields go: the field's teams and the box score players, who are on no field.
  const runParticipantIds = [
    ...(await db.sportEventParticipant.findMany({ where: { sportEventId: { in: eventIds } }, select: { participantId: true } })),
    ...(await db.sportEventRoundMatchGamePlayerStat.findMany({ where: { game: { sportEventId: { in: eventIds } } }, select: { participantId: true } })),
  ].map((row) => row.participantId);
  if (eventIds.length) {
    await db.sportEventRoundMatch.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventParticipantStanding.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventSlotParticipantValuation.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventParticipant.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: eventIds } } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  await deleteRunParticipants(db, runParticipantIds, { unfieldedOnly: true });
  await putBackCurrentSeasons(db, originalSeasons);
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: the test data files\' box scores', () => {
  it('finds box scores in at least two leagues\' test data files', () => {
    expect(new Set(EVENTS.map((row) => row.league)).size).toBeGreaterThanOrEqual(2);
  });

  it.each(EVENTS.map((row) => [row.league, row.event, row] as const))(
    '%s, %s: loads every Game\'s box score, each line on the participant of its feed id with the file\'s stats',
    async (_league, _event, row) => {
      const tag = `${RUN}-${row.league}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
      const file = oneEventOf(row.file, row.league, row.event)(tag, SEASON);
      const [league] = file.sportLeagues;
      const [event] = league.events;
      const db = getFunctionalPrisma();
      const sportLeague = expectDefined(expectDefined((await listSportLeagues({ client: admin.client, query: { sport: row.sport } })).data).sportLeagues
        .find((each) => each.name === row.league), row.league);
      // A test event goes in its league's current Season (#2004), so the copy's year is made current first.
      if (!originalSeasons.has(sportLeague.id)) originalSeasons.set(sportLeague.id, sportLeague.currentSeasonId);
      await withCurrentSeason(db, sportLeague.id, SEASON);

      const report = await loadSportData(file, { getClient: () => Promise.resolve(admin.client), now: new Date(), mode: LoadMode.APPLY, resultsThrough: EVERY_GAME_PLAYED });
      const boxScores = expectDefined(event.boxScores);
      expect(report.filter((each) => each.subject === LoadSubject.BOX_SCORE).map((each) => [each.action, each.detail]))
        .toEqual([[LoadAction.ADD, `${boxScores.length} of ${boxScores.length} Games' box scores`]]);

      const eventId = expectDefined(expectDefined((await listEvents({ client: admin.client, query: { sportLeagueId: sportLeague.id } })).data).events
        .find((each) => each.name === event.name), event.name).id;
      created.sportEventIds.add(eventId);
      const games = expectDefined((await getEventBracket({ client: admin.client, path: { eventId } })).data).matches
        .flatMap((match) => match.games.map((game) => ({ id: game.id, place: `${match.roundNumber}.${match.matchNumber}.${game.gameNumber}` })));
      const placeOf = new Map(games.map((game) => [game.id, game.place]));
      const stored = await db.sportEventRoundMatchGamePlayerStat.findMany({
        where: { sportEventRoundMatchGameId: { in: games.map((game) => game.id) } },
        select: { sportEventRoundMatchGameId: true, stat: true, value: true, participantId: true },
      });
      const feedIdOf = new Map((await db.participantProviderMapping.findMany({
        where: { sportLeagueId: sportLeague.id, provider: { code: FEED }, participantId: { in: stored.map((line) => line.participantId) } },
        select: { participantId: true, externalId: true },
      })).map((mapping) => [mapping.participantId, mapping.externalId]));

      const rosterFeedId = new Map((league.rosterPlayers ?? []).map((player) => [player.key, expectDefined(player.feedIds?.[FEED], player.key)]));
      const expected = boxScores.flatMap((box) => box.lines.flatMap((line) => Object.entries(line.stats)
        .map(([stat, value]) => `${box.roundNumber}.${box.matchNumber}.${box.gameNumber} ${expectDefined(rosterFeedId.get(line.player), line.player)} ${stat}=${value}`)));
      const loaded = stored.map((line) => `${expectDefined(placeOf.get(line.sportEventRoundMatchGameId))} ${expectDefined(feedIdOf.get(line.participantId), line.participantId)} ${line.stat}=${line.value}`);
      const byText = (left: string, right: string) => left.localeCompare(right);
      expect(loaded.sort(byText)).toEqual(expected.sort(byText));
    },
  );
});
