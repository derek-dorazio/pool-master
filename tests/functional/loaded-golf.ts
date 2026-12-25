import { autoAssignEventSlotPrices, getEvent, listEventParticipants, releaseEvent, replaceEventSlotTierAssignments, replaceEventSlotTiers, updateEvent, updateEventParticipants, type Client } from '@poolmaster/contract/sdk';
import { Sport, type ContestType } from '@poolmaster/shared/domain';
import { randomUUID } from 'node:crypto';
import { buildRegisteredUser, copyOfTemplate, promoteToRootAdmin } from './builders';
import { getFunctionalPrisma } from './setup';
import { standardPricingFor } from './standard-pricing';
import { tierSetSlotPath } from './tier-set-slot';
import { unmappedSlotFor } from '../support/sync-slots';
import { loadedEventId, strokePlaySeason, testDataCalendar, testDataLeague } from '../support/test-data-league';

/** One golfer of a loaded tournament's field: the league's participant and its row on the event. */
export type LoadedGolfer = {
  participantId: string;
  sportEventParticipantId: string;
  participantName: string;
};

/** A loaded tournament, the root admin who loaded it, and the one step of play a suite takes on it. */
export type LoadedGolfTournament = {
  sportEventId: string;
  sportLeagueId: string;
  /** The field in the order the golfers were given. */
  participants: LoadedGolfer[];
  /** The root admin the documents were sent as, for the admin steps a suite takes on the event. */
  admin: Client;
  /** Sends the tournament as begun, its start restated as just past: the event and its slot are under way, and its lock has passed. */
  start(): Promise<void>;
};

const PAR = 72;
const ROUNDS = 4;

/**
 * A golf tournament loaded as test data documents (#3291) into a tour of the test's own, starting a
 * few days from now, with `golferNames` its field in that order. The tour is a league of the run's
 * (`testDataLeague`), so `deleteTestDataLeagues` takes it and all that was loaded into it.
 * Its field arrives as the feed's FIELD document does, through the load route and the field sync,
 * never as rows a test writes.
 */
export async function loadedGolfTournament(input: { eventName: string; golferNames: readonly string[] }): Promise<LoadedGolfTournament> {
  const database = getFunctionalPrisma();
  const rootAdmin = await buildRegisteredUser({ displayName: 'Golf Loader' });
  await promoteToRootAdmin(rootAdmin);
  const admin = rootAdmin.client;
  const run = randomUUID().slice(0, 8);
  const league = await testDataLeague(database, { sport: Sport.GOLF, name: `Loaded Tour ${run}` });
  const { key: slotKey } = await unmappedSlotFor(database, { sportLeagueId: league.sportLeagueId, seasonIds: [league.seasonId] });
  const calendar = testDataCalendar();
  const externalId = `tournament-${run}`;
  const field = input.golferNames.map((name, index) => ({ externalId: `${run}-golfer-${String(index)}`, name, ranking: index + 1, rounds: Array.from({ length: ROUNDS }, () => PAR) }));
  const season = strokePlaySeason(league, calendar, {
    events: [{ externalId, name: input.eventName, slotKey, startDay: calendar.day(0), endDay: calendar.day(ROUNDS - 1), rounds: ROUNDS, par: PAR, holesPerRound: 18, field }],
  });
  await season.load(admin);
  const sportEventId = await loadedEventId(admin, league, externalId);
  const rows = (await listEventParticipants({ client: admin, path: { eventId: sportEventId } })).data.participants;
  const participants = input.golferNames.map((name) => {
    const row = rows.find((each) => each.participant.name === name);
    if (row === undefined) throw new Error(`The loaded field has no golfer "${name}"`);
    return { participantId: row.participantId, sportEventParticipantId: row.id, participantName: row.participant.name };
  });
  return {
    sportEventId,
    sportLeagueId: league.sportLeagueId,
    participants,
    admin,
    start: async () => {
      await season.start(admin, externalId);
    },
  };
}

/**
 * A copy of `sourceLeagueId`'s default template of `contestType` in the tournament's tour, as the
 * migration that adds a league seeds its setups: a tour of the run's holds no templates.
 */
export async function copyOfDefaultTemplate(tournament: LoadedGolfTournament, sourceLeagueId: string, contestType: ContestType): Promise<string> {
  const source = await getFunctionalPrisma().contestConfigTemplate.findFirstOrThrow({
    where: { sportLeagueId: sourceLeagueId, isDefault: true, active: true, contestType },
    select: { id: true },
  });
  return copyOfTemplate([tournament.sportEventId], source.id);
}

/**
 * The tournament's tiers as a root admin sets them by hand: `tiers` replaces its tier list, then
 * each golfer is placed as `placements` says, with the admin's note.
 */
export async function tierByHand(
  tournament: LoadedGolfTournament,
  tiers: ReadonlyArray<{ tierKey: string; tierNumber: number }>,
  placements: ReadonlyArray<{ sportEventParticipantId: string; tierKey: string; tierOrderIndex: number }>,
): Promise<void> {
  const path = await tierSetSlotPath(tournament.admin, tournament.sportEventId);
  const replaced = await replaceEventSlotTiers({ throwOnError: false, client: tournament.admin, path, body: { tiers: [...tiers] } });
  if (replaced.response?.status !== 200) throw new Error(`Replacing the tiers failed: ${JSON.stringify(replaced.error)}`);
  const placed = await replaceEventSlotTierAssignments({ throwOnError: false, client: tournament.admin, path, body: { assignments: [...placements], note: 'Tiered by hand for the suite.' } });
  if (placed.response?.status !== 200) throw new Error(`Placing the golfers failed: ${JSON.stringify(placed.error)}`);
}

/**
 * The tournament priced as a root admin prices it: by the Standard profile under `salaryCap`, then
 * each of `prices` entered by hand in the field grid, with the admin's note.
 */
export async function priceByHand(
  tournament: LoadedGolfTournament,
  salaryCap: number,
  prices: ReadonlyArray<{ sportEventParticipantId: string; price: number }>,
): Promise<void> {
  const path = await tierSetSlotPath(tournament.admin, tournament.sportEventId);
  const pricing = await standardPricingFor(tournament.admin);
  const priced = await autoAssignEventSlotPrices({ throwOnError: false, client: tournament.admin, path, body: { ...pricing, salaryCap } });
  if (priced.response?.status !== 200) throw new Error(`Pricing the field failed: ${JSON.stringify(priced.error)}`);
  const entered = await updateEventParticipants({ throwOnError: false, client: tournament.admin, path: { eventId: tournament.sportEventId }, body: { participants: [...prices], note: 'Priced by hand for the suite.' } });
  if (entered.response?.status !== 200) throw new Error(`Entering the prices failed: ${JSON.stringify(entered.error)}`);
}

/**
 * The tournament released for contests as a root admin releases it (#3291): its automatic lifecycle
 * off, so the suite moves it, then the release route, which runs the event's ready check.
 */
export async function releaseTournament(tournament: LoadedGolfTournament): Promise<void> {
  const { admin: client, sportEventId: eventId } = tournament;
  const manual = await updateEvent({ throwOnError: false, client, path: { eventId }, body: { autoLifecycleEnabled: false } });
  if (manual.response?.status !== 200) throw new Error(`Turning the lifecycle off failed: ${JSON.stringify(manual.error)}`);
  const released = await releaseEvent({ throwOnError: false, client, path: { eventId } });
  if (released.response?.status !== 200) throw new Error(`Releasing the tournament failed: ${JSON.stringify(released.error)}`);
  const status = (await getEvent({ client, path: { eventId } })).data.event.status;
  if (status !== 'SCHEDULED') throw new Error(`The released tournament is ${status}, not SCHEDULED`);
}
