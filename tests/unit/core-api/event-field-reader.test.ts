import { expect, jest } from '@jest/globals';
import { Sport } from '@poolmaster/shared/domain';
import { EventFieldReader } from '../../../packages/core-api/src/modules/events/event-field-reader';
import { InMemorySportEvents } from '../../support/in-memory-sport-events';

// An event's field as the contest and email readers read it (#1163, #1315, #3985), against an
// in-memory store: one read per question, alone or batched for a fan-out.

function setup() {
  const store = new InMemorySportEvents();
  const sport = store.addSport(Sport.GOLF);
  const sportLeagueId = store.addSportLeague(sport.id).id;
  const masters = store.addEvent({ sportLeagueId, sport: Sport.GOLF });
  const open = store.addEvent({ sportLeagueId, sport: Sport.GOLF });
  store.addToField(masters.id, store.addParticipant(sport.id, 'Ana').id, { seedNumber: 2 });
  store.addToField(masters.id, store.addParticipant(sport.id, 'Ben').id, { seedNumber: 1 });
  store.addToField(open.id, store.addParticipant(sport.id, 'Cy').id, { seedNumber: 1 });
  const sportEvents = store.sportEventRepo();
  const field = store.fieldRepo();
  return { masters, open, sportEvents, field, reader: new EventFieldReader({ sportEvents, field, setSlots: store.setSlots() }) };
}

const names = (rows: ReadonlyArray<{ participant: { name: string } }>) => rows.map((row) => row.participant.name);
const UNKNOWN_EVENT = { code: 'EVENT_NOT_FOUND', statusCode: 404 };

describe('EventFieldReader', () => {
  it('reads the rows a leaderboard shows, the rows scoring reads and a bracket\'s teams, each in seed order', async () => {
    const { masters, reader } = setup();

    expect(names(await reader.leaderboardField(masters.id))).toEqual(['Ben', 'Ana']);
    expect(names(await reader.scoringField(masters.id))).toEqual(['Ben', 'Ana']);
    expect((await reader.bracketTeams(masters.id)).map((team) => [team.name, team.seedNumber])).toEqual([['Ben', 1], ['Ana', 2]]);
  });

  it('reads how far each row of the event has played, one entry for every row on its field', async () => {
    const { masters, reader } = setup();

    expect(await reader.roundProgress(masters.id)).toEqual([
      expect.objectContaining({ standing: null, fieldResults: [] }),
      expect.objectContaining({ standing: null, fieldResults: [] }),
    ]);
  });

  it.each([
    ['the leaderboard\'s rows', (reader: EventFieldReader) => reader.leaderboardField('missing-event')],
    ['the leaderboard\'s players', (reader: EventFieldReader) => reader.leaderboardPlayers('missing-event', [])],
    ['the rows to score', (reader: EventFieldReader) => reader.scoringField('missing-event')],
    ['how far the field has played', (reader: EventFieldReader) => reader.roundProgress('missing-event')],
  ])('refuses %s of an unknown event with 404 EVENT_NOT_FOUND', async (_read, read) => {
    await expect(read(setup().reader)).rejects.toMatchObject(UNKNOWN_EVENT);
  });

  it('reads the players a leaderboard shows with the contest\'s covered slots to value them, and the players to score with none, alone or in a fan-out', async () => {
    const { masters, field, reader } = setup();
    const findPlayerFieldForEvent = jest.spyOn(field, 'findPlayerFieldForEvent');
    const findScoringPlayers = jest.spyOn(field, 'findScoringPlayers');

    for (const reads of [reader, reader.batchedForLeaderboards()]) {
      await expect(reads.leaderboardPlayers(masters.id, ['slot-1', 'slot-2'])).resolves.toEqual([]);
      await expect(reads.scoringPlayers(masters.id)).resolves.toEqual([]);
    }

    expect(findPlayerFieldForEvent.mock.calls.map(([event, slots]) => [event.sportEventId, slots])).toEqual([[masters.id, ['slot-1', 'slot-2']], [masters.id, ['slot-1', 'slot-2']]]);
    expect(findScoringPlayers.mock.calls).toEqual([[masters.id], [masters.id]]);
  });

  it('answers a fan-out\'s leaderboards from one read of the fields shown, one of the fields scored and one of the bracket teams, each event\'s own rows to it', async () => {
    const { masters, open, field, reader } = setup();
    const shownReads = jest.spyOn(field, 'findFieldsForEvents');
    const scoredReads = jest.spyOn(field, 'findScoringFields');
    const teamReads = jest.spyOn(field, 'findBracketTeams');
    const batched = reader.batchedForLeaderboards();

    const shown = await Promise.all([masters, open].map((event) => batched.leaderboardField(event.id)));
    const scored = await Promise.all([masters, open].map((event) => batched.scoringField(event.id)));
    const teams = await Promise.all([masters, open].map((event) => batched.bracketTeams(event.id)));

    expect(shown.map(names)).toEqual([['Ben', 'Ana'], ['Cy']]);
    expect(scored.map(names)).toEqual([['Ben', 'Ana'], ['Cy']]);
    expect(teams.map((each) => each.map((team) => team.name))).toEqual([['Ben', 'Ana'], ['Cy']]);
    expect([shownReads, scoredReads, teamReads].map((read) => read.mock.calls.length)).toEqual([1, 1, 1]);
    expect(batched.batchedForLeaderboards()).toBe(batched);
  });

  it('refuses a fan-out that names an unknown event with 404 EVENT_NOT_FOUND', async () => {
    const { masters, reader } = setup();
    const batched = reader.batchedForLeaderboards();

    await expect(Promise.all([batched.leaderboardField(masters.id), batched.leaderboardField('missing-event')])).rejects.toMatchObject(UNKNOWN_EVENT);
  });
});
