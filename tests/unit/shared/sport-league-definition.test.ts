import {
  eventSportDefinition,
  getSportDefinition,
  ParticipantType,
  ScoringFamily,
  Sport,
} from '@poolmaster/shared/domain';
import { sportPlay } from '../../support/sport-play';

// A sport league's definition (#934, #2001): its sport's, with the league's own participant type
// and scoring family, which the sport registry no longer carries.

describe('A sport league\'s definition, read off an event of it', () => {
  it('gives a sport league its sport\'s definition with the league\'s participant type and scoring family', () => {
    const definition = eventSportDefinition({ sport: Sport.BASEBALL, participantType: ParticipantType.TEAM, scoringFamily: ScoringFamily.HEAD_TO_HEAD });

    expect(definition).toEqual({ ...getSportDefinition(Sport.BASEBALL), participantType: ParticipantType.TEAM, scoringFamily: ScoringFamily.HEAD_TO_HEAD });
  });

  it('takes the league\'s play as it is, so a team golf league keeps stroke-play scoring', () => {
    const definition = eventSportDefinition({ sport: Sport.GOLF, participantType: ParticipantType.TEAM, scoringFamily: ScoringFamily.STROKE_PLAY });

    expect([definition.participantType, definition.scoringFamily]).toEqual([ParticipantType.TEAM, ScoringFamily.STROKE_PLAY]);
  });

  it('copies only the two play fields from an event row, never anything else on it', () => {
    const event = { ...sportPlay(Sport.GOLF), name: 'The Open', sport: Sport.GOLF };

    expect(eventSportDefinition(event)).toEqual({ ...getSportDefinition(Sport.GOLF), ...sportPlay(Sport.GOLF) });
  });
});

describe('An event read through its sport league', () => {
  it('reads its sport\'s definition with the participant type and scoring family the event carries', () => {
    const definition = eventSportDefinition({ sport: Sport.GOLF, participantType: ParticipantType.TEAM, scoringFamily: ScoringFamily.STROKE_PLAY });

    expect([definition.sport, definition.participantType, definition.scoringFamily]).toEqual([Sport.GOLF, ParticipantType.TEAM, ScoringFamily.STROKE_PLAY]);
  });
});
