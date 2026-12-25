import {
  ADMIN_OVERRIDE_FACT_SUBJECTS,
  AdminOverrideFact,
  AdminOverrideSubject,
  adminOverrideKeyOf,
  adminOverrideSubjectKeyOf,
} from '@poolmaster/shared/domain';

describe('an admin override\'s key and location', () => {
  const FACTS = Object.values(AdminOverrideFact);

  it('keys every fact by its own fact and subject id, keeping nothing else the override carries', () => {
    for (const fact of FACTS) {
      expect(adminOverrideKeyOf({ fact, subjectId: 'row-1', ...{ note: 'not part of the key' } })).toEqual({ fact, subjectId: 'row-1' });
    }
  });

  it('holds each fact\'s subject in the one column for its kind of row: a kickoff and a status by its Game, a side\'s period scores, final score, golf round and race result by the side result, a player\'s box score stat by its stat row, a field row\'s facts by the row, a Season\'s stated schedule by the Season, a Season slot\'s entered start and a week\'s poll by the slot, a participant\'s own facts by the participant, its tier and price in a slot\'s set by its valuation, an event\'s own name and venue by the event', () => {
    expect(Object.fromEntries(FACTS.map((fact) => [fact, [ADMIN_OVERRIDE_FACT_SUBJECTS[fact], adminOverrideSubjectKeyOf(fact)]]))).toEqual({
      [AdminOverrideFact.GAME_KICKOFF]: [AdminOverrideSubject.GAME, 'sportEventRoundMatchGameId'],
      [AdminOverrideFact.GAME_STATUS]: [AdminOverrideSubject.GAME, 'sportEventRoundMatchGameId'],
      [AdminOverrideFact.GAME_PERIOD_SCORES]: [AdminOverrideSubject.GAME_SIDE, 'sportEventRoundMatchGameSideResultId'],
      [AdminOverrideFact.GAME_SIDE_SCORE]: [AdminOverrideSubject.GAME_SIDE, 'sportEventRoundMatchGameSideResultId'],
      [AdminOverrideFact.STROKE_PLAY_ROUND]: [AdminOverrideSubject.GAME_SIDE, 'sportEventRoundMatchGameSideResultId'],
      [AdminOverrideFact.RACE_RESULT]: [AdminOverrideSubject.GAME_SIDE, 'sportEventRoundMatchGameSideResultId'],
      [AdminOverrideFact.GAME_PLAYER_STAT]: [AdminOverrideSubject.GAME_PLAYER_STAT, 'sportEventRoundMatchGamePlayerStatId'],
      [AdminOverrideFact.FIELD_ROW_RANKING]: [AdminOverrideSubject.FIELD_ROW, 'sportEventParticipantId'],
      [AdminOverrideFact.FIELD_ROW_SEED]: [AdminOverrideSubject.FIELD_ROW, 'sportEventParticipantId'],
      [AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]: [AdminOverrideSubject.FIELD_ROW, 'sportEventParticipantId'],
      [AdminOverrideFact.FIELD_ROW_STATUS]: [AdminOverrideSubject.FIELD_ROW, 'sportEventParticipantId'],
      [AdminOverrideFact.FIELD_ROW_PLACE]: [AdminOverrideSubject.FIELD_ROW, 'sportEventParticipantId'],
      [AdminOverrideFact.SEASON_SCHEDULE_STATE]: [AdminOverrideSubject.SEASON, 'sportLeagueSeasonId'],
      [AdminOverrideFact.SEASON_SLOT_START]: [AdminOverrideSubject.SEASON_SLOT, 'seasonSlotId'],
      [AdminOverrideFact.PARTICIPANT_NAME]: [AdminOverrideSubject.PARTICIPANT, 'participantId'],
      [AdminOverrideFact.PARTICIPANT_NATIONALITY]: [AdminOverrideSubject.PARTICIPANT, 'participantId'],
      [AdminOverrideFact.PARTICIPANT_STATUS]: [AdminOverrideSubject.PARTICIPANT, 'participantId'],
      [AdminOverrideFact.SLOT_VALUATION_TIER]: [AdminOverrideSubject.SLOT_VALUATION, 'sportEventSlotParticipantValuationId'],
      [AdminOverrideFact.SLOT_VALUATION_PRICE]: [AdminOverrideSubject.SLOT_VALUATION, 'sportEventSlotParticipantValuationId'],
      [AdminOverrideFact.EVENT_NAME]: [AdminOverrideSubject.EVENT, 'sportEventId'],
      [AdminOverrideFact.EVENT_VENUE]: [AdminOverrideSubject.EVENT, 'sportEventId'],
      [AdminOverrideFact.EVENT_LOCATION]: [AdminOverrideSubject.EVENT, 'sportEventId'],
      [AdminOverrideFact.WEEK_POLL]: [AdminOverrideSubject.SEASON_SLOT, 'seasonSlotId'],
    });
  });
});
