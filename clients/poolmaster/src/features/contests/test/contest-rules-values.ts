import { EMPTY_CONTEST_RULES, type ContestRulesValues } from '../contest-rules/rules-module';

/** Rules fields as a typical setup's rules fill them (the API's template rules), for the rules form tests. */
export const SETUP_RULES_VALUES: ContestRulesValues = {
  ...EMPTY_CONTEST_RULES,
  countedScores: '4',
  maxEntriesPerTeam: '1',
  picksPerEntry: '4',
  picksPerTier: '1',
  rosterSize: '6',
  maxSquaresPerEntry: '10',
  survivorLives: 1,
  survivorReuseTeams: true,
};
