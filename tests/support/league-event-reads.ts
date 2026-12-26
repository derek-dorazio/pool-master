import { getEvent, listSportLeagueEventOverviews, type Client, type SportEventDto } from '@poolmaster/contract/sdk';

/**
 * Every event of one sport league, each as its own read gives it (#3974): the sport league page's
 * list (`listSportLeagueEventOverviews`, by start, earliest first), then `getEvent` for each. What a
 * test reads where it needs an event's whole read (its slots, tier sets, provider ids or a root
 * admin's counts) for a league's events, through the routes the screens use: the API has no list
 * of whole event reads by sport league, and the event list (`listEvents`) is a sport's events open
 * for contests only.
 *
 * Don't use for: a test that needs only what the sport league page shows of each event (id, names,
 * dates, status, field size): read `listSportLeagueEventOverviews` alone.
 */
export async function leagueEventReads(client: Client, sportLeagueId: string): Promise<SportEventDto[]> {
  const listed = await listSportLeagueEventOverviews({ client, path: { sportLeagueId }, throwOnError: true });
  return Promise.all(listed.data.events.map(async ({ id }) => (await getEvent({ client, path: { eventId: id }, throwOnError: true })).data.event));
}
