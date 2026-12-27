import {
  findSportLeagueEventsAtProviderId,
  listSportLeagueEventOverviews,
  type Client,
  type SportEventsAtProviderIdQuery,
  type SportEventsAtProviderIdResponse,
  type SportLeagueEventOverviewDto,
} from '@poolmaster/contract/sdk';

/**
 * Every event of one sport league as the sport league page lists it (#3974): id, names, dates,
 * status and field size, by start, earliest first. What a test reads where it checks a league's
 * events as a whole.
 *
 * Don't use for: finding the event a provider names by its id (`leagueEventAtProviderId`); one
 * event's detail (its slots, tier sets or provider ids): read `getEvent` for that one event.
 */
export async function leagueEventsListed(client: Client, sportLeagueId: string): Promise<SportLeagueEventOverviewDto[]> {
  return (await listSportLeagueEventOverviews({ client, path: { sportLeagueId }, throwOnError: true })).data.events;
}

/**
 * The sport league's event a provider names by one id, its id and status, or undefined while none
 * (#3974): the first by start, as the test data sender takes a document's event.
 *
 * Don't use for: a league's events as a whole (`leagueEventsListed`); one event's detail (`getEvent`).
 */
export async function leagueEventAtProviderId(
  client: Client,
  sportLeagueId: string,
  providerCode: SportEventsAtProviderIdQuery['providerCode'],
  externalId: string,
): Promise<SportEventsAtProviderIdResponse['events'][number] | undefined> {
  const { data } = await findSportLeagueEventsAtProviderId({ client, query: { sportLeagueId, providerCode, externalId }, throwOnError: true });
  return data.events.at(0);
}
