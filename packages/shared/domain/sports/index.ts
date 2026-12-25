/** The sport registry and the rules every sport shares; `getSportDefinition` is the one lookup. */

export type { SportDefinition } from './sport-definition';
export { SPORT_DEFINITIONS, getSportDefinition } from './registry';
export { seriesWinsNeeded } from './round-label';
export { eventSportDefinition, type SportLeagueEvent, type SportLeaguePlay } from './sport-league-definition';
