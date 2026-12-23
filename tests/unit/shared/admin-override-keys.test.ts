import {
  ADMIN_OVERRIDE_FACT_SUBJECTS,
  AdminOverrideFact,
  AdminOverrideSubject,
  adminOverrideKeyOf,
  adminOverrideSubjectKeyOf,
  eventLocationOf,
} from '@poolmaster/shared/domain';

describe('an admin override\'s key and location', () => {
  const FACTS = Object.values(AdminOverrideFact);

  it('keys every fact by its own fact and subject id, keeping nothing else the override carries', () => {
    for (const fact of FACTS) {
      expect(adminOverrideKeyOf({ fact, subjectId: 'row-1', ...{ note: 'not part of the key' } })).toEqual({ fact, subjectId: 'row-1' });
    }
  });

  it('holds each fact\'s subject in the one column for its kind of row: a kickoff by its Game, a side\'s period scores, final score and golf round by the side result, a field row\'s facts by the row, a Season\'s stated schedule by the Season, a Season slot\'s entered start by the slot, a participant\'s own facts by the participant', () => {
    expect(Object.fromEntries(FACTS.map((fact) => [fact, [ADMIN_OVERRIDE_FACT_SUBJECTS[fact], adminOverrideSubjectKeyOf(fact)]]))).toEqual({
      [AdminOverrideFact.GAME_KICKOFF]: [AdminOverrideSubject.GAME, 'sportEventRoundMatchGameId'],
      [AdminOverrideFact.GAME_PERIOD_SCORES]: [AdminOverrideSubject.GAME_SIDE, 'sportEventRoundMatchGameSideResultId'],
      [AdminOverrideFact.GAME_SIDE_SCORE]: [AdminOverrideSubject.GAME_SIDE, 'sportEventRoundMatchGameSideResultId'],
      [AdminOverrideFact.STROKE_PLAY_ROUND]: [AdminOverrideSubject.GAME_SIDE, 'sportEventRoundMatchGameSideResultId'],
      [AdminOverrideFact.FIELD_ROW_RANKING]: [AdminOverrideSubject.FIELD_ROW, 'sportEventParticipantId'],
      [AdminOverrideFact.FIELD_ROW_SEED]: [AdminOverrideSubject.FIELD_ROW, 'sportEventParticipantId'],
      [AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]: [AdminOverrideSubject.FIELD_ROW, 'sportEventParticipantId'],
      [AdminOverrideFact.FIELD_ROW_STATUS]: [AdminOverrideSubject.FIELD_ROW, 'sportEventParticipantId'],
      [AdminOverrideFact.SEASON_SCHEDULE_STATE]: [AdminOverrideSubject.SEASON, 'sportLeagueSeasonId'],
      [AdminOverrideFact.SEASON_SLOT_START]: [AdminOverrideSubject.SEASON_SLOT, 'seasonSlotId'],
      [AdminOverrideFact.PARTICIPANT_NAME]: [AdminOverrideSubject.PARTICIPANT, 'participantId'],
      [AdminOverrideFact.PARTICIPANT_NATIONALITY]: [AdminOverrideSubject.PARTICIPANT, 'participantId'],
      [AdminOverrideFact.PARTICIPANT_STATUS]: [AdminOverrideSubject.PARTICIPANT, 'participantId'],
    });
  });
});

describe('eventLocationOf', () => {
  it('answers the location itself for a subject in an event, and null for a Season, a Season slot or a participant, which are in none', () => {
    const side = { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: 'event-1', gameId: 'game-1', sideNumber: 1 } as const;
    const fieldRow = { subject: AdminOverrideSubject.FIELD_ROW, sportEventId: 'event-1', sportEventParticipantId: 'row-1' } as const;
    const season = { subject: AdminOverrideSubject.SEASON, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1' } as const;
    const seasonSlot = { subject: AdminOverrideSubject.SEASON_SLOT, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', seasonSlotId: 'slot-1' } as const;
    const participant = { subject: AdminOverrideSubject.PARTICIPANT, sportLeagueId: 'league-1', participantId: 'participant-1' } as const;

    expect([eventLocationOf(side), eventLocationOf(fieldRow), eventLocationOf(season), eventLocationOf(seasonSlot), eventLocationOf(participant)]).toEqual([side, fieldRow, null, null, null]);
  });
});
