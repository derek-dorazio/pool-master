/**
 * A participant's feed id (#2040): the provider's own raw id, never prefixed with its league. A
 * SportLeagueParticipantProviderMapping is unique on provider, id, sport league and kind of participant, so
 * a team and a golfer the provider numbers alike, or two leagues' team 12, never collide.
 */
export function participantFeedId(providerId: number): string {
  return String(providerId);
}

/**
 * The feed ids of the teams some games name, each once in the order first named (#2907): a game's
 * side the feed has not decided yet (a knockout tie still to be played) names no team. What an
 * event's read games show of who plays its Season; the events sync decides from them.
 */
export function teamsNamedBy(teamIds: ReadonlyArray<number | null | undefined>): string[] {
  return [...new Set(teamIds.flatMap((id) => (id === null || id === undefined ? [] : [participantFeedId(id)])))];
}
