import type { PrismaPlayInOutcome } from '@prisma/client';
import type { ClientFor, TransactionClientFor } from '../composition/model-owners';
import type { RepositoryTransactionClient } from '../core/repository-client';

/** A definition play-in link as a Season copy reads it. */
const DEFINITION_LINK_SELECT = { id: true, slotId: true, matchNumber: true, outcome: true, toDefinitionSeatId: true, toMatchNumber: true, toSideNumber: true } as const;

/**
 * Copies the definition's play-in links (#2369) between a Season's real slots once both ends exist:
 * the play-in slot a link starts from and, for a seat target, the main-round Season seat copied
 * from the definition seat it names. A link waits for whichever end is made second, so either slot
 * may be made first; a link already copied is skipped by its source key. A test slot's links are
 * its event's (`copyTestPlayInLinks`), never a real slot's.
 */
export async function copyPlayInLinks(
  tx: TransactionClientFor<'sportCatalog'>,
  seasonSlots: ReadonlyArray<{ sportLeagueCompetitionSlotId: string; sportLeagueSeasonCompetitionId: string; isTestData: boolean }>,
): Promise<void> {
  const realSlots = seasonSlots.filter((slot) => !slot.isTestData);
  if (realSlots.length === 0) return;
  const definitionSlotIds = [...new Set(realSlots.map((slot) => slot.sportLeagueCompetitionSlotId))];
  const links = await tx.sportLeagueCompetitionPlayInLink.findMany({
    where: { OR: [{ slotId: { in: definitionSlotIds } }, { toSeat: { sportLeagueCompetitionSlotId: { in: definitionSlotIds } } }] },
    select: DEFINITION_LINK_SELECT,
  });
  if (links.length === 0) return;
  const seasonCompetitionIds = [...new Set(realSlots.map((slot) => slot.sportLeagueSeasonCompetitionId))];
  const targetSeatIds = links.flatMap((link) => (link.toDefinitionSeatId === null ? [] : [link.toDefinitionSeatId]));
  const [sourceSlots, targetSeats] = await Promise.all([
    tx.sportLeagueSeasonCompetitionSlot.findMany({
      where: { isTestData: false, sportLeagueSeasonCompetitionId: { in: seasonCompetitionIds }, sportLeagueCompetitionSlotId: { in: [...new Set(links.map((link) => link.slotId))] } },
      select: { id: true, sportLeagueCompetitionSlotId: true, sportLeagueSeasonCompetitionId: true },
    }),
    targetSeatIds.length === 0
      ? Promise.resolve([])
      : tx.sportLeagueSeasonCompetitionSlotBracketSeat.findMany({
        where: { isTestData: false, sportLeagueSeasonCompetitionId: { in: seasonCompetitionIds }, definitionSeatId: { in: targetSeatIds } },
        select: { id: true, definitionSeatId: true, sportLeagueSeasonCompetitionId: true },
      }),
  ]);
  const data = sourceSlots.flatMap((source) => links.filter((link) => link.slotId === source.sportLeagueCompetitionSlotId).flatMap((link) => {
    const toSeat = link.toDefinitionSeatId === null
      ? null
      : targetSeats.find((seat) => seat.definitionSeatId === link.toDefinitionSeatId && seat.sportLeagueSeasonCompetitionId === source.sportLeagueSeasonCompetitionId);
    // The main-round slot is not made yet: its seat's link is copied when it is.
    if (toSeat === undefined) return [];
    return [seasonLinkOf(source, link, toSeat?.id ?? null)];
  }));
  if (data.length > 0) await tx.sportLeagueSeasonCompetitionPlayInLink.createMany({ data, skipDuplicates: true });
}

/**
 * What a test slot's link copy reads of a Season slot (#3693): its definition's play-in links and
 * its own test seats. A select an event read can carry, so an event made with its slots reads it
 * in the same joined statement (`SportEventRepository.createMany`).
 */
export const EVENT_LINK_SEASON_SLOT_SELECT = {
  id: true,
  isTestData: true,
  sportLeagueSeasonCompetitionId: true,
  definition: { select: { playInLinks: { select: DEFINITION_LINK_SELECT } } },
  bracketSeats: { where: { isTestData: true }, select: { id: true, definitionSeatId: true } },
} as const;

/** A Season slot as `EVENT_LINK_SEASON_SLOT_SELECT` reads it. */
interface EventLinkSlot {
  id: string;
  isTestData: boolean;
  sportLeagueSeasonCompetitionId: string;
  definition: { playInLinks: ReadonlyArray<{ id: string; matchNumber: number; outcome: PrismaPlayInOutcome; toDefinitionSeatId: string | null; toMatchNumber: number | null; toSideNumber: number | null }> };
  bracketSeats: ReadonlyArray<{ id: string; definitionSeatId: string | null }>;
}

/**
 * Copies the definition's play-in links (#2369) between the test slots each of these events holds
 * (#3693): a test event is one bracket of its own, the slots its document names
 * (`providerEventGroupOf`), so a test play-in slot links only to its own event's seats. A link
 * whose main-round slot the event does not hold yet waits for the document that names it, and a
 * link already copied is skipped by its source key. Writes once, only when a link is new; reads
 * nothing, the events' slots having been read with `EVENT_LINK_SEASON_SLOT_SELECT`.
 */
export async function writeEventPlayInLinks(tx: RepositoryTransactionClient, events: ReadonlyArray<{ slots: ReadonlyArray<{ seasonSlot: EventLinkSlot }> }>): Promise<void> {
  const data = eventPlayInLinksOf(events);
  if (data.length > 0) await tx.sportLeagueSeasonCompetitionPlayInLink.createMany({ data, skipDuplicates: true });
}

/** The play-in links between the test slots each event holds, from its slots as read. */
function eventPlayInLinksOf(events: ReadonlyArray<{ slots: ReadonlyArray<{ seasonSlot: EventLinkSlot }> }>) {
  return events.flatMap((event) => {
    const slots = event.slots.map(({ seasonSlot }) => seasonSlot).filter((slot) => slot.isTestData);
    const seats = slots.flatMap((slot) => slot.bracketSeats);
    return slots.flatMap((source) => source.definition.playInLinks.flatMap((link) => {
      if (link.toDefinitionSeatId === null) return [seasonLinkOf(source, link, null)];
      const toSeat = seats.find((seat) => seat.definitionSeatId === link.toDefinitionSeatId);
      // The event holds no main-round slot with that seat yet: the link is copied when it takes one.
      return toSeat === undefined ? [] : [seasonLinkOf(source, link, toSeat.id)];
    }));
  });
}

/** `writeEventPlayInLinks` for the slots of each group, one test event's, not read yet: one read of them all first. */
export async function copyTestPlayInLinks(db: ClientFor<'sportCatalog'>, groups: ReadonlyArray<readonly string[]>): Promise<void> {
  if (groups.length === 0) return;
  const rows = await db.sportLeagueSeasonCompetitionSlot.findMany({ relationLoadStrategy: 'join', where: { id: { in: [...new Set(groups.flat())] }, isTestData: true }, select: EVENT_LINK_SEASON_SLOT_SELECT });
  const slots = new Map(rows.map((row) => [row.id, row] as const));
  const data = eventPlayInLinksOf(groups.map((ids) => ({
    slots: ids.flatMap((id) => {
      const seasonSlot = slots.get(id);
      return seasonSlot === undefined ? [] : [{ seasonSlot }];
    }),
  })));
  if (data.length > 0) await db.sportLeagueSeasonCompetitionPlayInLink.createMany({ data, skipDuplicates: true });
}

/** A Season play-in link row: the definition link copied from one Season slot, to its Season seat or a match side. */
function seasonLinkOf(
  source: { id: string; sportLeagueSeasonCompetitionId: string },
  link: { id: string; matchNumber: number; outcome: PrismaPlayInOutcome; toMatchNumber: number | null; toSideNumber: number | null },
  toSeasonSeatId: string | null,
) {
  return {
    sportLeagueSeasonCompetitionId: source.sportLeagueSeasonCompetitionId,
    seasonSlotId: source.id,
    matchNumber: link.matchNumber,
    outcome: link.outcome,
    toSeasonSeatId,
    toMatchNumber: link.toMatchNumber,
    toSideNumber: link.toSideNumber,
    definitionLinkId: link.id,
  };
}
