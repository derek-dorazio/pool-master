/**
 * A set's bracket seats (#3290): the seeds, seed group names and play-in links of a postseason
 * whose field comes from its Season's seats. A game feed of these leagues sends no seeds, so a
 * root admin keys them in (the set-bracket-seeds skill); the sender does the same through the same
 * routes, once the EVENTS document has made the events and before their FIELD and SCORES load.
 * A run that finds every seat, name and link already right writes nothing, and no seat is ever
 * removed: a seat whose team changes is emptied, then filled. A set whose seats leave the bracket
 * short fails the event's SEATS_FILLED ready check, and the run stops there, saying so.
 */
import { z } from 'zod';
import {
  getEvent,
  getSeasonSeedGroups,
  getSeasonSlotBracketSeats,
  listParticipantProviderMappings,
  listSportLeagueConferences,
  setSeasonSlotBracketSeats,
  setSeasonSlotPlayInLinks,
  type Client,
  type SeasonSlotBracketSeatsResponse,
  type SetSeasonSlotBracketSeatsRequest,
  type SetSeasonSlotPlayInLinksRequest,
} from '@poolmaster/contract/sdk';

const Code = z.string().regex(/^[A-Z][A-Z0-9_]*$/);

/** One team's seat as the set states it: by its seed in a seed group, or by the play-in match and side it starts on. */
const SeatEntrySchema = z.object({
  /** The provider's id for the team, as the set's documents name it. */
  teamExternalId: z.string().min(1),
  /** The seed group's code where the seed is in a named group (a region); null for the team's conference's group, or a league-wide one. */
  seedGroupCode: Code.nullable(),
  /** The team's conference code, which picks its seat's group where `seedGroupCode` is null; null for a league with none. */
  conferenceCode: z.string().min(1).nullable(),
  /** Null for a play-in seat, which has no seed line. */
  seed: z.number().int().positive().nullable(),
  playIn: z.object({ matchNumber: z.number().int().min(1), sideNumber: z.number().int().min(1).max(2) }).nullable(),
});

export const EventSeatsSchema = z.object({
  /** The event, by the provider's id the set's documents give it. */
  eventExternalId: z.string().min(1),
  seats: z.array(SeatEntrySchema).min(1),
  /** The names this Season gives the seed groups that take one each Season (a region's name). */
  seedGroupNames: z.array(z.object({ seedGroupCode: Code, name: z.string().min(1) })),
  /** Where each play-in match's winner goes: the main-round seat of a seed in a group. */
  playInLinks: z.array(z.object({ matchNumber: z.number().int().min(1), toSeedGroupCode: Code, toSeed: z.number().int().positive() })),
});
export type EventSeats = z.output<typeof EventSeatsSchema>;

type SeatsOfSlot = SeasonSlotBracketSeatsResponse['slot'];
type SeatWrite = NonNullable<SetSeasonSlotBracketSeatsRequest['seats']>[number];
type PlayInLinkWrite = SetSeasonSlotPlayInLinksRequest['links'][number];

/** What the seating changed, for the run's report. */
export type SeatingRow = { readonly event: string; readonly seatsWritten: number; readonly namesWritten: number; readonly linksWritten: boolean };

/**
 * Seats one event as its set states, through the routes a root admin uses. `participantOf` turns
 * the set's team id into our participant id; a team the league does not have yet stops the run.
 */
export async function seatEvent(client: Client, options: {
  readonly sportEventId: string;
  readonly sportLeagueId: string;
  readonly seats: EventSeats;
  readonly testDataProviderId: string;
}): Promise<SeatingRow> {
  const { event } = await must(getEvent({ client, path: { eventId: options.sportEventId } }), `Read event ${options.sportEventId}`);
  const name = event.name ?? options.seats.eventExternalId;
  const slots: SeatsOfSlot[] = [];
  for (const slot of event.slots) {
    const { slot: seats } = await must(getSeasonSlotBracketSeats({ client, path: { seasonSlotId: slot.id } }), `Read the bracket seats of ${name}`);
    if (seats.seats.length > 0) slots.push(seats);
  }
  if (slots.length === 0) throw new Error(`${name}: the set states seats, and the event has none`);
  const namesWritten = await nameSeedGroups(client, name, slots[0]?.seasonSlotId ?? '', options.seats.seedGroupNames);
  if (!slots.every((slot) => slot.editable)) return { event: name, seatsWritten: 0, namesWritten, linksWritten: false };

  const participantOf = await participantsOf(client, options.testDataProviderId, slots);
  const { conferences } = await must(listSportLeagueConferences({ client, path: { sportLeagueId: options.sportLeagueId } }), `Read the conferences of ${name}`);
  const conferenceIdOf = new Map(conferences.map((conference) => [conference.code, conference.id]));
  const wanted = new Map<string, string>();
  for (const entry of options.seats.seats) {
    const participantId = participantOf.get(entry.teamExternalId);
    if (participantId === undefined) throw new Error(`${name}: ${entry.teamExternalId} is not one of the Season's teams by the test data provider's ids`);
    const { playIn } = entry;
    if (playIn !== null) {
      const fits = slots.flatMap((slot) => slot.seats.filter((seat) => seat.seed === null && seat.matchNumber === playIn.matchNumber && seat.startingSideNumber === playIn.sideNumber));
      wanted.set(onlyOne(fits, `${name}: ${entry.teamExternalId}'s play-in match ${String(playIn.matchNumber)} side ${String(playIn.sideNumber)}`).id, participantId);
      continue;
    }
    if (entry.seed === null) continue;
    const conferenceId = entry.conferenceCode === null ? null : conferenceIdOf.get(entry.conferenceCode) ?? null;
    const fits = slots.flatMap((slot) => slot.seats.filter((seat) => {
      const group = slot.groups.find((each) => each.id === seat.seedGroupId);
      const inGroup = entry.seedGroupCode === null ? [null, conferenceId].includes(group?.conferenceId ?? null) : group?.code === entry.seedGroupCode;
      return seat.seed === entry.seed && inGroup;
    }));
    wanted.set(onlyOne(fits, `${name}: ${entry.teamExternalId}'s seed ${String(entry.seed)}`).id, participantId);
  }
  // A team holds one seat of a competition, so every seat whose team changes is emptied first, then filled.
  const writes = (pick: (seat: SeatsOfSlot['seats'][number]) => string | null | undefined) => slots.flatMap((slot) => {
    const seats: SeatWrite[] = slot.seats.flatMap((seat) => {
      const participantId = pick(seat);
      return participantId === undefined ? [] : [{ seatId: seat.id, participantId }];
    });
    return seats.length === 0 ? [] : [{ seasonSlotId: slot.seasonSlotId, seats }];
  });
  const emptied = writes((seat) => (seat.participantId !== null && wanted.has(seat.id) && wanted.get(seat.id) !== seat.participantId ? null : undefined));
  const seated = writes((seat) => {
    const participantId = wanted.get(seat.id);
    return participantId !== undefined && participantId !== seat.participantId ? participantId : undefined;
  });
  for (const { seasonSlotId, seats } of [...emptied, ...seated]) {
    await must(setSeasonSlotBracketSeats({ client, path: { seasonSlotId }, body: { seats } }), `Seat ${name}`);
  }
  const linksWritten = await linkPlayIns(client, name, slots, options.seats);
  // The set's seats must fill the bracket: an empty seat or an unnamed group is a set to fix, never a run to go on with.
  const { event: seatedEvent } = await must(getEvent({ client, path: { eventId: options.sportEventId } }), `Read event ${name}`);
  // A released event has no ready checks left; its seats were filled before it was.
  const seatsCheck = seatedEvent.releaseChecks?.find((check) => check.key === 'SEATS_FILLED');
  if (seatsCheck !== undefined && !seatsCheck.passed) throw new Error(`${name}: seats.json leaves its bracket's seats unfilled; the SEATS_FILLED ready check fails`);
  return { event: name, seatsWritten: seated.reduce((count, slot) => count + slot.seats.length, 0), namesWritten, linksWritten };
}

/** Our participant id of each Season team the seats offer, by the test data provider's id for it. */
async function participantsOf(client: Client, testDataProviderId: string, slots: readonly SeatsOfSlot[]): Promise<Map<string, string>> {
  const teams = [...new Set(slots.flatMap((slot) => slot.teams.map((team) => team.participantId)))];
  const byExternalId = new Map<string, string>();
  for (const participantId of teams) {
    const { providerMappings } = await must(listParticipantProviderMappings({ client, path: { id: participantId } }), `Read participant ${participantId}'s provider ids`);
    for (const mapping of providerMappings.filter((each) => each.providerId === testDataProviderId)) byExternalId.set(mapping.externalId, participantId);
  }
  return byExternalId;
}

async function nameSeedGroups(client: Client, name: string, seasonSlotId: string, names: EventSeats['seedGroupNames']): Promise<number> {
  if (names.length === 0) return 0;
  const { groups } = await must(getSeasonSeedGroups({ client, path: { seasonSlotId } }), `Read the seed groups of ${name}`);
  const writes = names.flatMap(({ seedGroupCode, name: groupName }) => {
    const group = groups.find((each) => each.code === seedGroupCode);
    if (group === undefined) throw new Error(`${name}: no seed group ${seedGroupCode}`);
    return group.seasonName === groupName ? [] : [{ seedGroupId: group.id, name: groupName }];
  });
  if (writes.length > 0) await must(setSeasonSlotBracketSeats({ client, path: { seasonSlotId }, body: { seedGroupNames: writes } }), `Name the seed groups of ${name}`);
  return writes.length;
}

/** Sets where each play-in winner goes, on the slot whose seats the play-in teams start on; links already right are not written again. */
async function linkPlayIns(client: Client, name: string, slots: readonly SeatsOfSlot[], seats: EventSeats): Promise<boolean> {
  if (seats.playInLinks.length === 0) return false;
  const starts = seats.seats.flatMap((entry) => (entry.playIn === null ? [] : [entry.playIn]));
  const playIn = onlyOne(slots.filter((slot) => slot.seats.some((seat) => seat.seed === null && starts.some((start) => start.matchNumber === seat.matchNumber && start.sideNumber === seat.startingSideNumber))), `${name}: the slot its play-in teams start on`);
  const wanted: PlayInLinkWrite[] = seats.playInLinks.map((link) => {
    const fits = slots.filter((slot) => slot !== playIn).flatMap((slot) => slot.seats.filter((seat) => seat.seed === link.toSeed && slot.groups.find((group) => group.id === seat.seedGroupId)?.code === link.toSeedGroupCode));
    return { matchNumber: link.matchNumber, outcome: 'WINNER', toSeatId: onlyOne(fits, `${name}: play-in match ${String(link.matchNumber)}'s winner's seat ${link.toSeedGroupCode} ${String(link.toSeed)}`).id, toMatchNumber: null, toSideNumber: null };
  });
  const stored = playIn.playInLinks;
  const same = stored.length === wanted.length && wanted.every((link) => stored.some((each) => each.matchNumber === link.matchNumber && each.outcome === link.outcome && each.toSeatId === link.toSeatId));
  if (same) return false;
  await must(setSeasonSlotPlayInLinks({ client, path: { seasonSlotId: playIn.seasonSlotId }, body: { links: wanted } }), `Link the play-in winners of ${name}`);
  return true;
}

function onlyOne<T>(fits: readonly T[], what: string): T {
  const [only] = fits;
  if (fits.length !== 1 || only === undefined) throw new Error(`${what} fits ${String(fits.length)} bracket seats, not one`);
  return only;
}

async function must<T>(call: Promise<{ data?: T; error?: unknown; response?: Response }>, what: string): Promise<T> {
  const { data, error, response } = await call;
  if (data === undefined) throw new Error(`${what}: HTTP ${String(response?.status)} ${JSON.stringify(error)}`);
  return data;
}
