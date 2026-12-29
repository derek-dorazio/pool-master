import { RosterPicks, type RosterPicksDeps } from '../../../packages/core-api/src/modules/contest-entry-picks/roster-picks';
import { RosterPickPool, type PickedFieldRowFacts, type SeasonTeamPick } from '@poolmaster/shared/db';
import type { ContestEntryPick } from '@poolmaster/shared/domain';

const at = (minute: number) => new Date(Date.UTC(2026, 8, 1, 12, minute));
const facts = (id: string, minute: number, pickSequence?: number) => ({ id, entryId: 'entry-1', isAutoPicked: false, lineupSlot: 1, pickSequence, pickedAt: at(minute), createdAt: at(minute), updatedAt: at(minute) });
const fieldPick = (id: string, sportEventParticipantId: string, minute: number, pickSequence?: number): ContestEntryPick => ({ ...facts(id, minute, pickSequence), sportEventParticipantId });
const teamPick = (id: string, sportLeagueSeasonTeamId: string, minute: number): SeasonTeamPick => ({ ...facts(id, minute), sportLeagueSeasonTeamId });

const ROWS: PickedFieldRowFacts[] = [
  { id: 'lions-1', sportEventId: 'week-1', participantId: 'lions' },
  { id: 'lions-2', sportEventId: 'week-2', participantId: 'lions' },
  { id: 'bears-2', sportEventId: 'week-2', participantId: 'bears' },
];

function rosterPicks(held: { field?: ContestEntryPick[]; seasonTeams?: SeasonTeamPick[] }, stored: { names?: string[]; teams?: string[] } = {}, asked: string[][] = []) {
  const teams = stored.teams ?? ['lions', 'bears'];
  const deps: RosterPicksDeps = {
    picks: {
      findFieldPicksInEvents: async (_entryIds, sportEventIds) => (held.field ?? []).filter((pick) => {
        const row = ROWS.find((each) => each.id === pick.sportEventParticipantId);
        return row === undefined || sportEventIds.includes(row.sportEventId);
      }),
      findFieldPicks: async () => held.field ?? [],
      findSeasonTeamPicks: async () => held.seasonTeams ?? [],
    },
    play: {
      findFieldRows: async (ids) => {
        asked.push([...ids]);
        return ROWS.filter((row) => ids.includes(row.id));
      },
      findFieldRowsOf: async (participantIds, sportEventIds) => {
        asked.push([...participantIds]);
        return ROWS.filter((row) => participantIds.includes(row.participantId) && sportEventIds.includes(row.sportEventId));
      },
    },
    seasonTeams: { findParticipantIdsOfTeams: async (ids) => new Map(ids.flatMap((id) => (teams.includes(id.replace('team-', '')) ? [[id, id.replace('team-', '')] as const] : []))) },
    participants: { findNamesInOrder: async (ids) => {
      asked.push([...ids]);
      return ids.filter((id) => (stored.names ?? ['lions', 'bears']).includes(id)).map((id) => ({ id, name: `The ${id}` }));
    } },
  };
  return new RosterPicks(deps);
}

describe('RosterPicks', () => {
  it('findByEntriesAndEvents answers a Season team as its row in each event whose field holds it, and as the named team itself in one that does not', async () => {
    const answered = await rosterPicks({ seasonTeams: [teamPick('p-bears', 'team-bears', 1), teamPick('p-lions', 'team-lions', 0)] }).findByEntriesAndEvents(['entry-1'], ['week-1', 'week-2'], RosterPickPool.SEASON_TEAMS);

    expect(answered.map((pick) => [pick.id, pick.sportEventId, pick.sportEventParticipantId])).toEqual([
      ['p-lions', 'week-1', 'lions-1'],
      ['p-lions', 'week-2', 'lions-2'],
      ['p-bears', 'week-2', 'bears-2'],
      ['p-bears', 'week-1', null],
    ]);
    expect(answered.at(-1)).toMatchObject({ seasonTeam: { sportLeagueSeasonTeamId: 'team-bears', participantId: 'bears', participantName: 'The bears' } });
    expect(answered[0]).not.toHaveProperty('sportLeagueSeasonTeamId');
  });

  it('findByEntriesWithParticipant lists a Season team once, as its row in the first of the contest\'s events whose field holds it, and none for a team in no field', async () => {
    const picks = rosterPicks({ seasonTeams: [teamPick('p-bears', 'team-bears', 0), teamPick('p-lions', 'team-lions', 1)] });

    expect((await picks.findByEntriesWithParticipant(['entry-1'], ['week-1', 'week-2'])).map((pick) => [pick.sportEventParticipantId, pick.participant]))
      .toEqual([['bears-2', { participantId: 'bears', participantName: 'The bears' }], ['lions-1', { participantId: 'lions', participantName: 'The lions' }]]);
    expect((await picks.findByEntriesWithParticipant(['entry-1'], ['week-1'])).map((pick) => pick.id)).toEqual(['p-lions']);
  });

  it('orders a draw\'s picks by their place in the deal, then a member\'s by when they were made, then by id', async () => {
    const picks = rosterPicks({ field: [fieldPick('later', 'lions-2', 9), fieldPick('b', 'bears-2', 3), fieldPick('a', 'lions-1', 3), fieldPick('second', 'lions-2', 0, 2), fieldPick('first', 'bears-2', 0, 1)] });

    expect((await picks.findByEntriesWithParticipant(['entry-1'], [])).map((pick) => pick.id)).toEqual(['first', 'second', 'a', 'b', 'later']);
  });

  it('findOfEntryInEvent asks for no row the caller has read, and only for one it has not', async () => {
    const asked: string[][] = [];
    const picks = rosterPicks({ field: [fieldPick('p-lions', 'lions-2', 0), fieldPick('p-bears', 'bears-2', 1)] }, {}, asked);

    const judged = await picks.findOfEntryInEvent('entry-1', 'week-2', RosterPickPool.EVENT_FIELD, [{ id: 'lions-2', sportEventId: 'week-2', participantId: 'lions' }]);

    expect(judged.map((pick) => pick.participantId)).toEqual(['lions', 'bears']);
    expect(asked).toEqual([['bears-2']]);
  });

  it('findByEntriesInEvent answers the picks of the contest\'s pool alone, in the one event, and leaves out a pick whose row or team is gone', async () => {
    const picks = rosterPicks({
      field: [fieldPick('field-lions', 'lions-1', 0), fieldPick('field-gone', 'gone', 1), fieldPick('field-bears', 'bears-2', 2)],
      seasonTeams: [teamPick('team-pick', 'team-bears', 0), teamPick('team-gone', 'team-gone', 1)],
    });

    expect((await picks.findByEntriesInEvent(['entry-1'], 'week-1', RosterPickPool.EVENT_FIELD)).map((pick) => pick.id)).toEqual(['field-lions']);
    expect((await picks.findByEntriesInEvent(['entry-1'], 'week-2', RosterPickPool.SEASON_TEAMS)).map((pick) => [pick.id, pick.sportEventId])).toEqual([['team-pick', 'week-2']]);
  });

  it('findOfEntryInEvent answers what a pick change judges: the row, its participant and its lineup slot, null when it has none', async () => {
    const picks = rosterPicks({ field: [{ ...fieldPick('p1', 'lions-1', 0), lineupSlot: undefined }] });

    await expect(picks.findOfEntryInEvent('entry-1', 'week-1', RosterPickPool.EVENT_FIELD)).resolves
      .toEqual([{ id: 'p1', sportEventParticipantId: 'lions-1', participantId: 'lions', lineupSlot: null }]);
  });

  it('findInRoom joins the picks with the field the room holds, of either pool, and asks for a row or a name only where the room holds none', async () => {
    const lions = { id: 'lions-2', sportEventId: 'week-2', participantId: 'lions', participantName: 'Lions as the room shows them' };
    const asked: string[][] = [];
    const picks = rosterPicks({
      field: [fieldPick('p-lions', 'lions-2', 0), fieldPick('p-bears', 'bears-2', 1)],
      seasonTeams: [teamPick('t-lions', 'team-lions', 0), teamPick('t-bears', 'team-bears', 1)],
    }, {}, asked);

    const fieldPicks = await picks.findInRoom(['entry-1'], 'week-2', RosterPickPool.EVENT_FIELD, [lions]);
    const teamPicks = await picks.findInRoom(['entry-1'], 'week-2', RosterPickPool.SEASON_TEAMS, [lions]);

    const named = [['lions-2', 'Lions as the room shows them'], ['bears-2', 'The bears']];
    expect(fieldPicks.map((pick) => [pick.sportEventParticipantId, pick.participant.participantName])).toEqual(named);
    expect(teamPicks.map((pick) => [pick.sportEventParticipantId, pick.participant.participantName])).toEqual(named);
    expect(asked).toEqual([['bears-2'], ['bears'], ['bears'], ['bears']]);
  });

  it('throws for a picked participant with no stored name rather than showing none', async () => {
    await expect(rosterPicks({ field: [fieldPick('p1', 'lions-1', 0)] }, { names: [] }).findByEntriesInEvent(['entry-1'], 'week-1', RosterPickPool.EVENT_FIELD))
      .rejects.toThrow('Participant lions is picked and is not stored.');
  });
});
