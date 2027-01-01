/** What the API answers to a write in a league that takes no changes (`isLeagueReadOnly`, #2692). */
export const LEAGUE_READ_ONLY = {
  code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE',
  message: 'Inactive leagues are read-only outside lifecycle actions',
  statusCode: 400,
} as const;
