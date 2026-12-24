import { expect, type APIRequestContext, type Page } from '@playwright/test';
import type { SportLeagueSeasonListResponse, SportLeagueStructureResponse } from '@poolmaster/contract/sdk';
import { submitAndRead } from './browser-writes';
import { expectOk, type AuthHeaders } from './admin-api';

/**
 * #2004 — a journey plays in a seeded sport league, the one a migration added, and makes its event
 * the way a root admin makes a test event: a test slot of the league's current Season first, then
 * the event on that slot, on the New test event page, or through the API for a journey that builds
 * its catalog there. A league a test makes through the API has no slot definitions, so it can never
 * hold a test slot.
 */

export type SeededSportLeague = { id: string };

/** A seeded sport league of the sport, by its URL segment (a stable key, never its name), as the root admin's list reads it. */
export async function findSeededSportLeague(page: Page, sport: string, urlSegment: string): Promise<SeededSportLeague> {
  return findSeededSportLeagueThroughApi(page.request, {}, sport, urlSegment);
}

/** `findSeededSportLeague`, for a journey that signs its API calls with the admin's token. */
export async function findSeededSportLeagueThroughApi(api: APIRequestContext, headers: AuthHeaders, sport: string, urlSegment: string): Promise<SeededSportLeague> {
  const response = await expectOk(api.get('/api/v1/sport-leagues', { headers, params: { sport } }), `list ${sport} sport leagues`);
  const { sportLeagues } = (await response.json()) as { sportLeagues: Array<{ id: string; urlSegment: string }> };
  const found = sportLeagues.find((sportLeague) => sportLeague.urlSegment === urlSegment);
  if (!found) throw new Error(`no seeded ${sport} sport league has the URL segment "${urlSegment}"`);
  return { id: found.id };
}

/**
 * The slot definition a test slot plays: the league's first definition of that kind (a golf
 * tournament, a race, a knockout round) in a competition its current Season has, as the Structure
 * tab and the Season list read them, or the one with `slotKey` when a league has several of the
 * kind (NCAA men's football's bowls and conference title games are both TOURNAMENT slots), and
 * only in the competition `competitionCode` names, or `competitionId` is, when given (NCAA men's
 * basketball's tournament and its conference tournaments each have a QUARTERFINAL, #2155).
 */
async function currentSeasonDefinition(
  api: APIRequestContext,
  headers: AuthHeaders,
  sportLeagueId: string,
  slotKind: string,
  where: { slotKey?: string; competitionCode?: string; competitionId?: string } = {},
): Promise<{ id: string; competitionId: string }> {
  const [structureResponse, seasonsResponse] = await Promise.all([
    expectOk(api.get(`/api/v1/sport-leagues/${sportLeagueId}/structure`, { headers }), 'read the league structure'),
    expectOk(api.get(`/api/v1/sport-leagues/${sportLeagueId}/seasons`, { headers }), 'list Seasons'),
  ]);
  const { phases } = (await structureResponse.json()) as SportLeagueStructureResponse;
  const { seasons } = (await seasonsResponse.json()) as SportLeagueSeasonListResponse;
  const seasonCompetitions = new Set(
    seasons.find((season) => season.isCurrent)?.phases.flatMap((phase) => phase.competitions.map((competition) => competition.sportLeagueCompetitionId)) ?? [],
  );
  const definition = phases
    .flatMap((phase) => phase.competitions)
    .filter((competition) => seasonCompetitions.has(competition.id)
      && (where.competitionCode === undefined || competition.code === where.competitionCode)
      && (where.competitionId === undefined || competition.id === where.competitionId))
    .flatMap((competition) => competition.slots.map((slot) => ({ slot, competitionId: competition.id })))
    .find(({ slot }) => slot.slotKind === slotKind && (where.slotKey === undefined || slot.key === where.slotKey));
  if (!definition) throw new Error(`sport league ${sportLeagueId}'s current Season has no ${slotKind} slot definition${where.slotKey === undefined ? '' : ` ${where.slotKey}`}${where.competitionCode === undefined ? '' : ` in ${where.competitionCode}`}`);
  return { id: definition.slot.id, competitionId: definition.competitionId };
}

const pad = (value: number) => String(value).padStart(2, '0');

function dateTimeInput(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * On the New test event page: adds a test slot labelled `slotLabel` starting at `startsAt`, which
 * the form then picks, and creates the event `name` on it. The event takes the slot's dates and
 * plays `rounds` rounds in it (one unless given), and opens on its Field tab.
 */
export async function createTestEvent(
  page: Page,
  input: { sportUrlSegment: string; sportLeagueId: string; slotKind: string; slotLabel: string; startsAt: Date; name: string; rounds?: number; autoLifecycleEnabled?: boolean },
): Promise<{ id: string; sport: string; championshipYear: number }> {
  const { id: definitionId } = await currentSeasonDefinition(page.request, {}, input.sportLeagueId, input.slotKind);
  await page.goto(`/manage/sports/${input.sportUrlSegment}/events/new`);
  await page.getByTestId('root-admin-sport-event-create-tour').selectOption(input.sportLeagueId);
  await page.getByTestId('root-admin-test-slot-create-definition').selectOption(definitionId);
  await page.getByTestId('root-admin-test-slot-create-label').fill(input.slotLabel);
  await page.getByTestId('root-admin-test-slot-create-start').fill(dateTimeInput(input.startsAt));
  const { slot } = await submitAndRead<{ slot: { id: string } }>(
    page,
    'root-admin-test-slot-create-submit',
    'POST',
    `/api/v1/sport-leagues/${input.sportLeagueId}/test-slots`,
  );
  // The new slot is free, so the form offers it and picks it.
  await expect(page.getByTestId('root-admin-sport-event-create-slot')).toHaveValue(slot.id);
  await page.getByTestId('root-admin-sport-event-create-name').fill(input.name);
  if (input.rounds !== undefined) await page.getByTestId('root-admin-sport-event-create-rounds').fill(String(input.rounds));
  if (input.autoLifecycleEnabled === false) await page.getByTestId('root-admin-sport-event-create-auto-lifecycle').uncheck();
  const created = await submitAndRead<{ event: { id: string; sport: string; championshipYear: number } }>(
    page,
    'root-admin-sport-event-create-submit',
    'POST',
    '/api/v1/events',
  );
  await expect(page).toHaveURL(new RegExp(`/manage/sports/${input.sportUrlSegment}/events/${created.event.id}/field$`));
  await expect(page.getByTestId('root-admin-event-page')).toBeVisible();
  return created.event;
}

/**
 * Through the API, signed with the admin's token: adds a test slot labelled `slotLabel` from
 * `startsAt` to the league's current Season, and one more for each of `laterSlotKinds` a day apart,
 * and creates the event `name` on them. The event takes the slots' dates and plays a round in each
 * (#2008), so a bracket's rounds are its slots: a semifinal and a final are two. On one slot it
 * plays `rounds` rounds (one unless given).
 */
export async function createTestEventThroughApi(
  api: APIRequestContext,
  headers: AuthHeaders,
  input: { sportLeagueId: string; slotKind: string; slotKey?: string; competitionCode?: string; slotLabel: string; startsAt: string; name: string; rounds?: number; laterSlotKinds?: readonly string[]; autoLifecycleEnabled?: boolean },
): Promise<{ id: string }> {
  const slotKinds = [input.slotKind, ...(input.laterSlotKinds ?? [])];
  const seasonSlotIds: string[] = [];
  // The later rounds are of the first round's competition: one bracket.
  let competitionId: string | undefined;
  for (const [index, slotKind] of slotKinds.entries()) {
    const definition = await currentSeasonDefinition(api, headers, input.sportLeagueId, slotKind, index === 0
      ? { slotKey: input.slotKey, competitionCode: input.competitionCode }
      : { competitionId });
    competitionId = definition.competitionId;
    const slotDefinitionId = definition.id;
    const startsAt = new Date(Date.parse(input.startsAt) + index * 24 * 60 * 60 * 1000).toISOString();
    const slotResponse = await expectOk(
      api.post(`/api/v1/sport-leagues/${input.sportLeagueId}/test-slots`, { headers, data: { slotDefinitionId, label: input.slotLabel, start: { at: startsAt, precision: 'DATE_TIME' } } }),
      `add test slot ${input.slotLabel} (${slotKind})`,
    );
    seasonSlotIds.push(((await slotResponse.json()) as { slot: { id: string } }).slot.id);
  }
  const eventResponse = await expectOk(
    api.post('/api/v1/events/', {
      headers,
      data: { seasonSlotIds, name: input.name, ...(input.rounds === undefined ? {} : { rounds: input.rounds }), ...(input.autoLifecycleEnabled === undefined ? {} : { autoLifecycleEnabled: input.autoLifecycleEnabled }) },
    }),
    `create test event ${input.name}`,
  );
  const { event } = (await eventResponse.json()) as { event: { id: string } };
  return { id: event.id };
}
