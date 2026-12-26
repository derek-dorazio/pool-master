/**
 * A set's bracket seats (#3290): the seeds, seed group names and play-in links of a postseason
 * whose field comes from its Season's seats. A game feed of these leagues sends no seeds, so a
 * root admin keys them in (the set-bracket-seeds skill); the sender does the same through the same
 * routes, once the EVENTS document has made the events and before their FIELD and SCORES load.
 * A run that finds every seat, name and link already right writes nothing, and no seat is ever
 * removed: a seat whose team changes is emptied, then filled. A set whose seats leave the bracket
 * short fails the event's SEATS_FILLED ready check, and the run stops there, saying so.
 */
import {
  getEvent,
  getSeasonSeedGroups,
  getSeasonSlotBracketSeats,
  listSportLeagueConferences,
  listSportLeagueProviderMappings,
  setSeasonSlotBracketSeats,
  setSeasonSlotPlayInLinks,
  type Client,
  type SeasonSlotBracketSeatsResponse,
  type SetSeasonSlotBracketSeatsRequest,
  type SetSeasonSlotPlayInLinksRequest,
} from '@poolmaster/contract/sdk';
import { SlotKind } from '@poolmaster/contract';
import type { EventSeats } from './set-seats';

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
  /** The set's provider, whose ids the set names the teams by. */
  readonly providerId: string;
  /** When the bracket was announced, as the run sends it (moved for test data); left out, each seat takes the time of its write. */
  readonly teamsSetAt?: string;
}): Promise<SeatingRow> {
  const { event } = await must(getEvent({ client, path: { eventId: options.sportEventId } }), `Read event ${options.sportEventId}`);
  const name = event.name ?? options.seats.eventExternalId;
  const slots: SeatsOfSlot[] = [];
  const keyOf = new Map<string, string>();
  const playInSlots = new Set<string>();
  for (const slot of event.slots) {
    const { slot: seats } = await must(getSeasonSlotBracketSeats({ client, path: { seasonSlotId: slot.id } }), `Read the bracket seats of ${name}`);
    if (seats.seats.length > 0) slots.push(seats);
    keyOf.set(slot.id, slot.key);
    if (slot.slotKind === SlotKind.PLAY_IN) playInSlots.add(slot.id);
  }
  if (slots.length === 0) throw new Error(`${name}: the set states seats, and the event has none`);
  const namesWritten = await nameSeedGroups(client, name, slots[0]?.seasonSlotId ?? '', options.seats.seedGroupNames);
  if (!slots.every((slot) => slot.editable)) return { event: name, seatsWritten: 0, namesWritten, linksWritten: false };

  const participantOf = await participantsOf(client, options.providerId, options.sportLeagueId, slots);
  const { conferences } = await must(listSportLeagueConferences({ client, path: { sportLeagueId: options.sportLeagueId } }), `Read the conferences of ${name}`);
  const conferenceIdOf = new Map(conferences.map((conference) => [conference.code, conference.id]));
  // A seat a play-in link fills takes that match's winner, never a team of its own (the NBA's and MLS's 8 place).
  const linkFilled = new Set(slots.flatMap((slot) => slot.playInLinks.flatMap((link) => (link.toSeatId === null ? [] : [link.toSeatId]))));
  const wanted = new Map<string, string>();
  // The group each seat whose group the Season sets takes with its team (#3693, a Euro third-placed team's).
  const wantedGroup = new Map<string, string>();
  for (const entry of options.seats.seats) {
    const participantId = participantOf.get(entry.teamExternalId);
    if (participantId === undefined) throw new Error(`${name}: ${entry.teamExternalId} is not one of the Season's teams by the set's provider's ids`);
    const { playIn } = entry;
    if (playIn !== null) {
      const fits = slots.filter((slot) => playInSlots.has(slot.seasonSlotId)).flatMap((slot) => slot.seats.filter((seat) => seat.seed === null && seat.matchNumber === playIn.matchNumber && seat.startingSideNumber === playIn.sideNumber));
      wanted.set(onlyOne(fits, `${name}: ${entry.teamExternalId}'s play-in match ${String(playIn.matchNumber)} side ${String(playIn.sideNumber)}`).id, participantId);
      continue;
    }
    const { unseeded } = entry;
    if (unseeded !== null) {
      const fits = slots.filter((slot) => keyOf.get(slot.seasonSlotId) === unseeded.slotKey).flatMap((slot) => slot.seats.filter((seat) => seat.seed === null && seat.seedGroupId === null && seat.matchNumber === unseeded.matchNumber && seat.startingSideNumber === unseeded.sideNumber));
      wanted.set(onlyOne(fits, `${name}: ${entry.teamExternalId}'s unseeded place, ${unseeded.slotKey} match ${String(unseeded.matchNumber)} side ${String(unseeded.sideNumber)}`).id, participantId);
      continue;
    }
    if (entry.seed === null) continue;
    const { groupSetSeat, seed } = entry;
    if (groupSetSeat !== null) {
      const onSlot = slots.filter((slot) => keyOf.get(slot.seasonSlotId) === groupSetSeat.slotKey);
      const fits = onSlot.flatMap((slot) => slot.seats.filter((seat) => seat.groupSetPerSeason && seat.seed === seed && seat.matchNumber === groupSetSeat.matchNumber && seat.startingSideNumber === groupSetSeat.sideNumber));
      const seatId = onlyOne(fits, `${name}: ${entry.teamExternalId}'s seat whose group the Season sets, ${groupSetSeat.slotKey} match ${String(groupSetSeat.matchNumber)} side ${String(groupSetSeat.sideNumber)}`).id;
      // Every slot of a competition offers the competition's groups.
      const group = onSlot[0]?.groups.find((each) => each.code === entry.seedGroupCode);
      if (group === undefined) throw new Error(`${name}: ${entry.teamExternalId}'s seed group ${entry.seedGroupCode ?? '(none)'} is not one of the competition's`);
      wanted.set(seatId, participantId);
      wantedGroup.set(seatId, group.id);
      continue;
    }
    const conferenceId = entry.conferenceCode === null ? null : conferenceIdOf.get(entry.conferenceCode) ?? null;
    const fits = slots.flatMap((slot) => slot.seats.filter((seat) => {
      const group = slot.groups.find((each) => each.id === seat.seedGroupId);
      const inGroup = entry.seedGroupCode === null ? [null, conferenceId].includes(group?.conferenceId ?? null) : group?.code === entry.seedGroupCode;
      return seat.seed === entry.seed && !seat.groupSetPerSeason && inGroup && !linkFilled.has(seat.id);
    }));
    wanted.set(onlyOne(fits, `${name}: ${entry.teamExternalId}'s seed ${String(entry.seed)}`).id, participantId);
  }
  // A team holds one seat of a competition, so every seat whose team changes is emptied first, then
  // filled. A seat whose group the Season sets takes its group with its team, and gives it up when emptied.
  type Seat = SeatsOfSlot['seats'][number];
  const isRight = (seat: Seat) => wanted.get(seat.id) === seat.participantId && (wantedGroup.get(seat.id) ?? seat.seedGroupId) === seat.seedGroupId;
  const writes = (pick: (seat: Seat) => string | null | undefined) => slots.flatMap((slot) => {
    const seats: SeatWrite[] = slot.seats.flatMap((seat) => {
      const participantId = pick(seat);
      if (participantId === undefined) return [];
      return [{ seatId: seat.id, participantId, ...(seat.groupSetPerSeason && { seedGroupId: participantId === null ? null : wantedGroup.get(seat.id) ?? null }) }];
    });
    return seats.length === 0 ? [] : [{ seasonSlotId: slot.seasonSlotId, seats }];
  });
  const emptied = writes((seat) => (seat.participantId !== null && wanted.has(seat.id) && !isRight(seat) ? null : undefined));
  const seated = writes((seat) => {
    const participantId = wanted.get(seat.id);
    return participantId !== undefined && !isRight(seat) ? participantId : undefined;
  });
  for (const { seasonSlotId, seats } of emptied) {
    await must(setSeasonSlotBracketSeats({ client, path: { seasonSlotId }, body: { seats } }), `Seat ${name}`);
  }
  for (const { seasonSlotId, seats } of seated) {
    await must(setSeasonSlotBracketSeats({ client, path: { seasonSlotId }, body: { seats, ...(options.teamsSetAt !== undefined && { teamsSetAt: options.teamsSetAt }) } }), `Seat ${name}`);
  }
  const linksWritten = await linkPlayIns(client, name, slots.filter((slot) => playInSlots.has(slot.seasonSlotId)), slots, options.seats);
  // The set's seats must fill the bracket: an empty seat or an unnamed group is a set to fix, never a run to go on with.
  const { event: seatedEvent } = await must(getEvent({ client, path: { eventId: options.sportEventId } }), `Read event ${name}`);
  // A released event has no ready checks left; its seats were filled before it was.
  const seatsCheck = seatedEvent.releaseChecks?.find((check) => check.key === 'SEATS_FILLED');
  if (seatsCheck !== undefined && !seatsCheck.passed) throw new Error(`${name}: seats.json leaves its bracket's seats unfilled; the SEATS_FILLED ready check fails`);
  return { event: name, seatsWritten: seated.reduce((count, slot) => count + slot.seats.length, 0), namesWritten, linksWritten };
}

/**
 * Our participant id of each Season team the seats offer, by the set's provider's id for it:
 * one read of the league's identities at the provider, however many teams the bracket seats.
 */
async function participantsOf(client: Client, providerId: string, sportLeagueId: string, slots: readonly SeatsOfSlot[]): Promise<Map<string, string>> {
  const teams = new Set(slots.flatMap((slot) => slot.teams.map((team) => team.participantId)));
  const { providerMappings } = await must(listSportLeagueProviderMappings({ client, query: { providerId, sportLeagueId } }), 'Read the league\'s ids at the set\'s provider');
  return new Map(providerMappings.filter((mapping) => teams.has(mapping.participantId)).map((mapping) => [mapping.externalId, mapping.participantId]));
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
async function linkPlayIns(client: Client, name: string, playInSlots: readonly SeatsOfSlot[], slots: readonly SeatsOfSlot[], seats: EventSeats): Promise<boolean> {
  if (seats.playInLinks.length === 0) return false;
  const starts = seats.seats.flatMap((entry) => (entry.playIn === null ? [] : [entry.playIn]));
  const playIn = onlyOne(playInSlots.filter((slot) => slot.seats.some((seat) => seat.seed === null && starts.some((start) => start.matchNumber === seat.matchNumber && start.sideNumber === seat.startingSideNumber))), `${name}: the slot its play-in teams start on`);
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
