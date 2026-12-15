import { ContestType, ParticipantType, ScoringFamily, Sport } from '@poolmaster/shared/domain';

/**
 * Who competes in a sport's leagues and how they are scored, as the leagues are seeded (#2001).
 * Test data only: the app reads both from each sport league, never from the sport. A fixture
 * built for a sport takes its league's play from here unless the test sets it.
 */
const SPORT_PLAY: Readonly<Record<Sport, { participantType: ParticipantType; scoringFamily: ScoringFamily }>> = {
  [Sport.GOLF]: { participantType: ParticipantType.INDIVIDUAL, scoringFamily: ScoringFamily.STROKE_PLAY },
  [Sport.HORSE_RACING]: { participantType: ParticipantType.INDIVIDUAL, scoringFamily: ScoringFamily.FINISH_POSITION },
  [Sport.AUTO_RACING]: { participantType: ParticipantType.INDIVIDUAL, scoringFamily: ScoringFamily.FINISH_POSITION },
  [Sport.CYCLING]: { participantType: ParticipantType.INDIVIDUAL, scoringFamily: ScoringFamily.FINISH_POSITION },
  [Sport.RUNNING]: { participantType: ParticipantType.INDIVIDUAL, scoringFamily: ScoringFamily.FINISH_POSITION },
  [Sport.TENNIS]: { participantType: ParticipantType.INDIVIDUAL, scoringFamily: ScoringFamily.HEAD_TO_HEAD },
  [Sport.BASKETBALL]: { participantType: ParticipantType.TEAM, scoringFamily: ScoringFamily.HEAD_TO_HEAD },
  [Sport.FOOTBALL]: { participantType: ParticipantType.TEAM, scoringFamily: ScoringFamily.HEAD_TO_HEAD },
  [Sport.HOCKEY]: { participantType: ParticipantType.TEAM, scoringFamily: ScoringFamily.HEAD_TO_HEAD },
  [Sport.BASEBALL]: { participantType: ParticipantType.TEAM, scoringFamily: ScoringFamily.HEAD_TO_HEAD },
  [Sport.SOCCER]: { participantType: ParticipantType.TEAM, scoringFamily: ScoringFamily.HEAD_TO_HEAD },
};

/** Each sport's name as the API sends it on a sport league (`sportName`), for a test fixture. */
const SPORT_NAME: Readonly<Record<Sport, string>> = {
  [Sport.GOLF]: 'Golf',
  [Sport.HORSE_RACING]: 'Horse racing',
  [Sport.AUTO_RACING]: 'Auto racing',
  [Sport.CYCLING]: 'Cycling',
  [Sport.RUNNING]: 'Running',
  [Sport.BASKETBALL]: 'Basketball',
  [Sport.FOOTBALL]: 'Football',
  [Sport.HOCKEY]: 'Hockey',
  [Sport.BASEBALL]: 'Baseball',
  [Sport.SOCCER]: 'Soccer',
  [Sport.TENNIS]: 'Tennis',
};

const ROSTER = [ContestType.TIERED, ContestType.BUDGET_PICK, ContestType.RANDOM_DRAW] as const;

/**
 * The contest types a sport's seeded leagues' templates offer, in the API's order, as the sport
 * league list answers them (#2020). Test data only: the app reads them from the API.
 */
const SPORT_CONTEST_TYPES: Readonly<Record<Sport, readonly ContestType[]>> = {
  [Sport.GOLF]: ROSTER,
  [Sport.HORSE_RACING]: ROSTER,
  [Sport.AUTO_RACING]: ROSTER,
  [Sport.CYCLING]: ROSTER,
  [Sport.RUNNING]: ROSTER,
  [Sport.TENNIS]: [...ROSTER, ContestType.BRACKET, ContestType.SURVIVOR],
  [Sport.BASKETBALL]: [...ROSTER, ContestType.PICK_EM, ContestType.BRACKET, ContestType.SURVIVOR, ContestType.SQUARES],
  [Sport.FOOTBALL]: [...ROSTER, ContestType.PICK_EM, ContestType.BRACKET, ContestType.SURVIVOR, ContestType.SQUARES],
  [Sport.HOCKEY]: [...ROSTER, ContestType.BRACKET, ContestType.SURVIVOR, ContestType.SQUARES],
  [Sport.BASEBALL]: [...ROSTER, ContestType.BRACKET, ContestType.SURVIVOR],
  [Sport.SOCCER]: [...ROSTER, ContestType.PICK_EM, ContestType.BRACKET, ContestType.SURVIVOR, ContestType.SQUARES],
};

/** The contest types a sport offers, as the API answers them, for a test fixture. */
export function sportContestTypes(sport: Sport): ContestType[] {
  return [...SPORT_CONTEST_TYPES[sport]];
}

/** Every sport with its contest types, as the sport league list's `sports` answers them (#2020). */
export function everySportContestTypes(): Array<{ sport: Sport; contestTypes: ContestType[]; isOffered: boolean }> {
  return Object.values(Sport).map((sport) => ({ sport, contestTypes: sportContestTypes(sport), isOffered: true }));
}

/** A sport's leagues' participant type and scoring family, for a test fixture. */
export function sportPlay(sport: Sport): { participantType: ParticipantType; scoringFamily: ScoringFamily } {
  return SPORT_PLAY[sport];
}

/** A sport league's sport name and formats as the API sends them (#2107), for a test fixture. */
export function sportFacts(sport: Sport): { sportName: string; contestTypes: ContestType[] } {
  return { sportName: SPORT_NAME[sport], contestTypes: sportContestTypes(sport) };
}
