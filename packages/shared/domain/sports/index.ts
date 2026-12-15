/** The sport registry and the rules every sport shares; `getSportDefinition` is the one lookup. */

export type { SportDefinition } from './sport-definition';
export { SPORT_DEFINITIONS, SUPPORTED_SPORTS, getSportDefinition } from './registry';
export { seriesWinsNeeded } from './round-label';
export { eventSportDefinition, sportLeagueDefinitionOf, type SportLeagueDefinition, type SportLeagueEvent, type SportLeaguePlay } from './sport-league-definition';
