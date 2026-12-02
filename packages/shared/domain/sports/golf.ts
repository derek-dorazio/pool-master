/** Golf's registry entry: its contest types and scoring definition. */

import { ContestType, Sport } from '../enums';
import type { SportDefinition } from './sport-definition';

export const golfSportDefinition: SportDefinition = {
  sport: Sport.GOLF,
  name: 'Golf',
  contestTypes: [ContestType.TIERED, ContestType.BUDGET_PICK, ContestType.RANDOM_DRAW],
  scoringDefinitions: ['GOLF_RELATIVE_TO_PAR_TOTAL'],
};
