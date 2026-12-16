/**
 * A provider switch's Game match (#2032): two teams and the day in the league's time zone, exactly
 * one candidate, never a name or a game number.
 */
import type { RemapGame } from '../../../packages/shared/db';
import { StartPrecision } from '../../../packages/shared/domain';
import { matchRemapGames } from '../../../packages/core-api/src/modules/ingestion/remap/remap-game-match';
import type { ProviderSeasonGame } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';

const NEW_YORK = 'America/New_York';

function ours(id: string, scheduledDate: string | null, teams: readonly [string, string] | null = ['t-bos', 't-nyy']): RemapGame {
  return { sportEventRoundMatchGameId: id, sportEventId: 'event-1', currentExternalId: `old-${id}`, scheduledDate: scheduledDate === null ? null : new Date(scheduledDate), teamExternalIds: teams, eventExternalIdAtTarget: null };
}

function feed(providerGameId: string, startsAt: string, teams: readonly [string, string] = ['t-nyy', 't-bos']): ProviderSeasonGame {
  return { providerGameId, providerEventId: 'slate-1', start: { at: new Date(startsAt), precision: StartPrecision.DATE_TIME }, teams };
}

describe('matchRemapGames', () => {
  it('matches a Game to the one new-provider game of its two teams on its day in the league\'s time zone, whichever side each team is on and whatever the time', () => {
    // 11:30 p.m. Eastern on 5 June is 03:30 UTC on 6 June: still the same day in New York.
    const result = matchRemapGames([ours('g1', '2026-06-06T03:30:00Z')], [feed('n1', '2026-06-05T23:05:00Z'), feed('n2', '2026-06-07T23:05:00Z')], NEW_YORK);
    expect(result.matched.map((pair) => [pair.game.sportEventRoundMatchGameId, pair.feed.providerGameId])).toEqual([['g1', 'n1']]);
    expect(result.unmatched).toEqual([]);
  });

  it('leaves a doubleheader\'s Games unmatched with two candidates each, rather than pairing them by order', () => {
    const doubleheader = [feed('n1', '2026-06-05T17:05:00Z'), feed('n2', '2026-06-05T23:05:00Z')];
    const result = matchRemapGames([ours('g1', '2026-06-05T17:05:00Z'), ours('g2', '2026-06-05T23:05:00Z')], doubleheader, NEW_YORK);
    expect(result.matched).toEqual([]);
    expect(result.unmatched.map((each) => [each.game.sportEventRoundMatchGameId, each.candidates])).toEqual([['g1', 2], ['g2', 2]]);
  });

  it('leaves unmatched a Game postponed to another day at one provider, one between other teams, one with no date and one whose team has no id at the new provider', () => {
    const result = matchRemapGames([
      ours('moved', '2026-06-05T23:05:00Z'),
      ours('other-teams', '2026-06-07T23:05:00Z', ['t-bos', 't-tor']),
      ours('undated', null),
      ours('unmapped-team', '2026-06-07T23:05:00Z', null),
    ], [feed('n1', '2026-06-06T23:05:00Z'), feed('n2', '2026-06-07T23:05:00Z')], NEW_YORK);
    expect(result.matched).toEqual([]);
    expect(result.unmatched.map((each) => [each.game.sportEventRoundMatchGameId, each.candidates])).toEqual([['moved', 0], ['other-teams', 0], ['undated', 0], ['unmapped-team', 0]]);
  });

  it('leaves unmatched two of our Games that each find the same one new-provider game, rather than giving it to either', () => {
    const result = matchRemapGames([ours('g1', '2026-06-05T17:05:00Z'), ours('g2', '2026-06-05T23:05:00Z')], [feed('n1', '2026-06-05T23:05:00Z')], NEW_YORK);
    expect(result.matched).toEqual([]);
    expect(result.unmatched.map((each) => [each.game.sportEventRoundMatchGameId, each.candidates, each.shared])).toEqual([['g1', 1, true], ['g2', 1, true]]);
  });
});
