import { LeaguePollSizes } from '../../../packages/core-api/src/modules/sport-catalog/league-poll-sizes';

// The poll size reader (#3975): it asks the sport catalog which provider league each league's
// events come from, asks the providers' owner each one's poll size, and joins the two by id.

function reader({ eventsFeeds = {}, seasonFeeds = {}, sizes = {} }: { eventsFeeds?: Record<string, string>; seasonFeeds?: Record<string, string>; sizes?: Record<string, number> }) {
  const feedOf = new Map(Object.entries(eventsFeeds));
  const sizeOf = new Map(Object.entries(sizes));
  const findEventsProviderLeagueIds = jest.fn(async (ids: readonly string[]) => new Map([...feedOf].filter(([id]) => ids.includes(id))));
  const findEventsProviderLeagueIdOfSeason = jest.fn(async (seasonId: string) => new Map(Object.entries(seasonFeeds)).get(seasonId) ?? null);
  const findPollRankCounts = jest.fn(async (ids: readonly string[]) => new Map([...sizeOf].filter(([id]) => ids.includes(id))));
  const pollSizes = new LeaguePollSizes({ sportLeagues: { findEventsProviderLeagueIds }, seasons: { findEventsProviderLeagueIdOfSeason }, providers: { findPollRankCounts } });
  return { pollSizes, findEventsProviderLeagueIds, findEventsProviderLeagueIdOfSeason, findPollRankCounts };
}

describe('LeaguePollSizes.ofLeagues', () => {
  it('gives each league the poll size of the provider league its events come from, and leaves out a league that is not synced and one whose feed sends no poll', async () => {
    const { pollSizes } = reader({ eventsFeeds: { college: 'feed-a', pro: 'feed-b' }, sizes: { 'feed-a': 25 } });

    await expect(pollSizes.ofLeagues(['college', 'pro', 'unsynced'])).resolves.toEqual(new Map([['college', 25]]));
  });

  it('asks the providers once for a provider league two leagues share', async () => {
    const { pollSizes, findPollRankCounts } = reader({ eventsFeeds: { men: 'feed-a', women: 'feed-a' }, sizes: { 'feed-a': 25 } });

    await expect(pollSizes.ofLeagues(['men', 'women'])).resolves.toEqual(new Map([['men', 25], ['women', 25]]));
    expect(findPollRankCounts.mock.calls).toEqual([[['feed-a']]]);
  });

  it('does not ask the providers when no league asked about is synced', async () => {
    const { pollSizes, findPollRankCounts } = reader({});

    await expect(pollSizes.ofLeagues(['unsynced'])).resolves.toEqual(new Map());
    expect(findPollRankCounts).not.toHaveBeenCalled();
  });
});

describe('LeaguePollSizes.ofSeason', () => {
  it('gives the poll size of the provider league the Season\'s league takes its events from', async () => {
    const { pollSizes, findPollRankCounts } = reader({ seasonFeeds: { 'season-2027': 'feed-a' }, sizes: { 'feed-a': 25 } });

    await expect(pollSizes.ofSeason('season-2027')).resolves.toBe(25);
    expect(findPollRankCounts.mock.calls).toEqual([[['feed-a']]]);
  });

  it('is null when the feed sends no poll', async () => {
    const { pollSizes } = reader({ seasonFeeds: { 'season-2027': 'feed-b' } });

    await expect(pollSizes.ofSeason('season-2027')).resolves.toBeNull();
  });

  it('is null, without asking the providers, when the Season\'s league is not synced or there is no such Season', async () => {
    const { pollSizes, findPollRankCounts } = reader({});

    await expect(pollSizes.ofSeason('no-such-season')).resolves.toBeNull();
    expect(findPollRankCounts).not.toHaveBeenCalled();
  });
});
