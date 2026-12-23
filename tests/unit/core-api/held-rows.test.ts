import { AdminOverrideFact, AdminOverrideSubject, type AdminOverrideFactAt, type AdminOverrideRecord } from '@poolmaster/shared/domain';
import { fieldRowsHeldByOverrides, gamesHeldByOverrides } from '../../../packages/core-api/src/modules/admin-overrides/held-rows';
import { factAt, standingOverrideOn } from '../../support/standing-overrides';

// Which rows a root admin's override holds (#3499, #3500): the one question a writer asks before it
// removes rows, answered in one read for the batch.

/** An override of any status, as the Games read answers it, at the place given. */
function recordAt(id: string, at: AdminOverrideFactAt): AdminOverrideRecord {
  return { ...standingOverrideOn('game-1', { id, ...at }), enteredBy: null, closeReason: null, closedValue: null };
}

describe('fieldRowsHeldByOverrides', () => {
  it('holds a field row for an override on the row or on its tier or price, reading each kind once for the batch (#3287)', async () => {
    const onRows = [standingOverrideOn('field-row-1', { id: 'override-1', subjectId: 'field-row-1', ...factAt(AdminOverrideFact.FIELD_ROW_SEED, { sportEventParticipantId: 'field-row-1' }) })];
    const onValuations = [standingOverrideOn('valuation-3', { id: 'override-2', subjectId: 'valuation-3', ...factAt(AdminOverrideFact.SLOT_VALUATION_TIER, { sportEventParticipantId: 'field-row-3' }) })];
    const asked: unknown[] = [];

    const held = await fieldRowsHeldByOverrides({
      standingOverridesOn: async (subject, ids) => { asked.push([subject, ids]); return onRows; },
      standingOverridesOnValuationsOf: async (sportEventId, ids) => { asked.push(['valuations', sportEventId, ids]); return onValuations; },
    }, 'event-1', ['field-row-1', 'field-row-2', 'field-row-3']);

    expect([...held.held]).toEqual(['field-row-1', 'field-row-3']);
    expect(held.overrides).toEqual([...onRows, ...onValuations]);
    expect(asked).toEqual([[AdminOverrideSubject.FIELD_ROW, ['field-row-1', 'field-row-2', 'field-row-3']], ['valuations', 'event-1', ['field-row-1', 'field-row-2', 'field-row-3']]]);
  });

  it('reads nothing for no rows', async () => {
    const read = jest.fn();

    expect((await fieldRowsHeldByOverrides({ standingOverridesOn: read, standingOverridesOnValuationsOf: read }, 'event-1', [])).held.size).toBe(0);
    expect(read).not.toHaveBeenCalled();
  });

  it('fails naming an override of a Game, a Season or a participant, which a read of field rows never answers', async () => {
    const asRead = (at: AdminOverrideFactAt, id: string) => fieldRowsHeldByOverrides({ standingOverridesOn: async () => [standingOverrideOn('x', { id, ...at })], standingOverridesOnValuationsOf: async () => [] }, 'event-1', ['field-row-1']);

    await expect(asRead(factAt(AdminOverrideFact.GAME_KICKOFF), 'kickoff')).rejects.toThrow('Admin override kickoff is of a Game, read as a field row\'s.');
    await expect(asRead(factAt(AdminOverrideFact.SEASON_SCHEDULE_STATE), 'season')).rejects.toThrow('Admin override season is of a Season, read as a field row\'s.');
    await expect(asRead(factAt(AdminOverrideFact.PARTICIPANT_NAME), 'participant')).rejects.toThrow('Admin override participant is of a participant, read as a field row\'s.');
    await expect(asRead(factAt(AdminOverrideFact.EVENT_NAME), 'event')).rejects.toThrow('Admin override event is of an event\'s own fact, read as a field row\'s.');
  });
});

describe('gamesHeldByOverrides', () => {
  it('holds a Game for an override on the Game or on a side of it, each Game once', async () => {
    const found = [
      recordAt('kickoff', factAt(AdminOverrideFact.GAME_KICKOFF, { gameId: 'game-1' })),
      recordAt('final', factAt(AdminOverrideFact.GAME_SIDE_SCORE, { gameId: 'game-1', sideNumber: 2 })),
      recordAt('periods', factAt(AdminOverrideFact.GAME_PERIOD_SCORES, { gameId: 'game-3' })),
    ];

    const held = await gamesHeldByOverrides({ overridesOnGames: async () => found }, ['game-1', 'game-2', 'game-3']);

    expect([...held.held]).toEqual(['game-1', 'game-3']);
    expect(held.overrides).toBe(found);
  });

  it('fails naming an override of a field row, which a read of Games never answers', async () => {
    const stray = recordAt('field-row', factAt(AdminOverrideFact.FIELD_ROW_STATUS));

    await expect(gamesHeldByOverrides({ overridesOnGames: async () => [stray] }, ['game-1'])).rejects.toThrow('Admin override field-row is of a field row or its valuation, read as a Game\'s.');
  });

  it('fails naming an override of a Season, which a read of Games never answers', async () => {
    const stray = recordAt('season', factAt(AdminOverrideFact.SEASON_SCHEDULE_STATE));

    await expect(gamesHeldByOverrides({ overridesOnGames: async () => [stray] }, ['game-1'])).rejects.toThrow('Admin override season is of a Season, read as a Game\'s.');
  });

  it('fails naming an override of a participant or of an event\'s own fact, which a read of Games never answers', async () => {
    const participant = recordAt('participant', factAt(AdminOverrideFact.PARTICIPANT_NAME));
    const eventFact = recordAt('event', factAt(AdminOverrideFact.EVENT_VENUE));

    await expect(gamesHeldByOverrides({ overridesOnGames: async () => [participant] }, ['game-1'])).rejects.toThrow('Admin override participant is of a participant, read as a Game\'s.');
    await expect(gamesHeldByOverrides({ overridesOnGames: async () => [eventFact] }, ['game-1'])).rejects.toThrow('Admin override event is of an event\'s own fact, read as a Game\'s.');
  });
});
