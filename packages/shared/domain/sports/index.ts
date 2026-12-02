/** The sport registry and the rules every sport shares; `getSportDefinition` is the one lookup. */

export { ScoringFamily } from './scoring-family';
export type { SportDefinition, SportNoun } from './sport-definition';
export { sportNoun, sportVocabulary, type SportVocabulary } from './sport-vocabulary';
export { SPORT_DEFINITIONS, SUPPORTED_SPORTS, getSportDefinition, sportAllowsContestType } from './registry';
export { formatParticipantStatusLabel } from './participant-status-label';
export { seriesWinsNeeded } from './round-label';
export { sportLeagueNounOf } from './league-nouns';
export { eventSportDefinition, sportLeagueDefinitionOf, type SportLeagueDefinition, type SportLeagueEvent, type SportLeaguePlay } from './sport-league-definition';
