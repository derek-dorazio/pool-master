/**
 * Who a contest of an offering covers (#3453): the count Create contest shows, and the names behind
 * it. A contest that starts at a later round covers the teams still in, never the event's field.
 */
import { expect } from '@jest/globals';
import { MatchStatus, SlotKind, type SportEventRoundMatchStructure } from '@poolmaster/shared/domain';
import { OfferingParticipantsReader } from '../../../packages/core-api/src/modules/contest-management/offering-participants-reader';
import { buildContestOffering } from '../../factories';
import { bracketMatches } from '../../support/bracket-fixtures';
import { roundSlot } from '../../support/round-slots';

const PLAYOFFS = { id: 'event-playoffs', sportLeagueSeasonId: 'nfl-2026', playsMatches: true, participantCount: 14 };
const GOLF = { id: 'event-golf', sportLeagueSeasonId: 'pga-2026', playsMatches: false, participantCount: 156 };
const WILD_CARD = roundSlot(SlotKind.QUARTERFINAL).seasonSlotId;
const SEMIS = roundSlot(SlotKind.SEMIFINAL).seasonSlotId;
const FINAL = roundSlot(SlotKind.FINAL).seasonSlotId;

/** The playoffs as they stand before a game: four play the first round, two more enter the semifinals on a bye. */
const BEFORE = shapes([['T3', 'T6'], ['T4', 'T5']], [[null, null], [null, null]]);
/** The same once the first round is over. */
const AFTER = shapes([['T3', 'T6'], ['T4', 'T5']], [['T1', 'T4'], ['T2', 'T3']]);

function shapes(first: (string | null)[][], semis: (string | null)[][]): SportEventRoundMatchStructure[] {
  const slotOf = [SlotKind.QUARTERFINAL, SlotKind.SEMIFINAL, SlotKind.FINAL] as const;
  return bracketMatches(PLAYOFFS.id, [first, semis, [[null, null]]].flatMap((games, index) => games.map(([home = null, away = null], place) => ({ matchNumber: index * 2 + place + 1, round: index + 1, home, away }))),
    (round) => roundSlot(slotOf[round - 1] ?? SlotKind.FINAL)).map(({ games: _games, ...match }) => match);
}

function readerOver(matches: readonly SportEventRoundMatchStructure[]) {
  const deps = {
    games: { slotParticipants: jest.fn(async (_season: string, ids: readonly string[]) => matches.filter((match) => ids.includes(match.slot.seasonSlotId))
      .flatMap((match) => match.sides.flatMap((side) => (side.sportEventParticipantId === null ? [] : [{ seasonSlotId: match.slot.seasonSlotId, participantId: side.sportEventParticipantId }])))) },
    // The byes' seats, and one still to be filled.
    seats: { findSlotSeats: jest.fn(async (ids: readonly string[]) => ['T1', 'T2', null].filter(() => ids.includes(SEMIS))
      .map((participantId, index) => ({ seatId: `seat-${String(index)}`, slotId: SEMIS, seedGroupId: null, seed: index + 1, matchNumber: null, startingSideNumber: null, participantId, teamSetAt: null }))) },
    participants: { findNamesInOrder: jest.fn(async (ids: readonly string[]) => [...ids].sort().map((id) => ({ id, name: `Team ${id}` }))) },
    field: { findFieldTeams: jest.fn(async (id: string) => (id === GOLF.id ? [{ id: 'row-1', participant: { id: 'amy', name: 'Amy' } }] : null)) },
  };
  return { deps, reader: new OfferingParticipantsReader(deps) };
}

const whole = buildContestOffering({ startingSlotId: WILD_CARD, seasonSlotIds: [WILD_CARD, SEMIS, FINAL] });
const fromSemis = buildContestOffering({ startingSlotId: SEMIS, seasonSlotIds: [SEMIS, FINAL] });
const finalOnly = buildContestOffering({ startingSlotId: FINAL, seasonSlotIds: [FINAL] });

describe('OfferingParticipantsReader.counted', () => {
  const countsOf = async (matches: SportEventRoundMatchStructure[]) => {
    const { deps, reader } = readerOver(matches);
    return { deps, counts: (await reader.counted(PLAYOFFS, [whole, fromSemis, finalOnly], matches)).map((offering) => offering.participantCount) };
  };

  it('counts the teams of the whole playoff once each with those on a bye, and gives a start whose teams are still to be decided no count', async () => {
    const { counts } = await countsOf(BEFORE);

    expect(counts).toEqual([6, null, null]);
  });

  it('counts only the teams still in for a contest starting at a later round, not the event\'s field, and still none for the final', async () => {
    const { counts } = await countsOf(AFTER);

    expect(counts).toEqual([6, 4, null]);
  });

  it('counts no team of a cancelled game\'s empty side as still to come', async () => {
    const { counts } = await countsOf([...AFTER, ...shapes([[null, null]], []).filter((match) => match.roundNumber === 1).map((match) => ({ ...match, status: MatchStatus.CANCELLED }))]);

    expect(counts).toEqual([6, 4, null]);
  });

  it('gives no count, not zero, while nobody is seated yet', async () => {
    const { reader } = readerOver([]);

    await expect(reader.counted(PLAYOFFS, [finalOnly], [])).resolves.toEqual([{ ...finalOnly, participantCount: null }]);
  });

  it('reads who is in the slots once for all the offerings that can be counted, no names, and nothing when none can be', async () => {
    const { deps } = await countsOf(AFTER);

    expect(deps.games.slotParticipants).toHaveBeenCalledTimes(1);
    expect(deps.games.slotParticipants).toHaveBeenCalledWith('nfl-2026', [WILD_CARD, SEMIS, FINAL]);
    expect(deps.seats.findSlotSeats).toHaveBeenCalledTimes(1);
    expect(deps.participants.findNamesInOrder).not.toHaveBeenCalled();
    const undecided = readerOver(BEFORE);
    await undecided.reader.counted(PLAYOFFS, [fromSemis, finalOnly], BEFORE);
    expect(undecided.deps.games.slotParticipants).not.toHaveBeenCalled();
  });

  it('counts the event\'s field for an event that plays no matches, reading nothing, and gives an empty field no count', async () => {
    const { deps, reader } = readerOver([]);

    expect((await reader.counted(GOLF, [whole], [])).map((offering) => offering.participantCount)).toEqual([156]);
    expect((await reader.counted({ ...GOLF, participantCount: 0 }, [whole], [])).map((offering) => offering.participantCount)).toEqual([null]);
    expect(deps.games.slotParticipants).not.toHaveBeenCalled();
  });
});

describe('OfferingParticipantsReader.namesOf', () => {
  it('names as many teams as the count says, in name order, those on a bye among them', async () => {
    const { reader } = readerOver(AFTER);

    const names = await reader.namesOf(PLAYOFFS, fromSemis.seasonSlotIds);

    expect(names).toEqual(['T1', 'T2', 'T3', 'T4'].map((id) => ({ participantId: id, name: `Team ${id}` })));
  });

  it('names the event\'s field for an event that plays no matches, asking no slot', async () => {
    const { deps, reader } = readerOver([]);

    await expect(reader.namesOf(GOLF, ['slot-golf'])).resolves.toEqual([{ participantId: 'amy', name: 'Amy' }]);
    await expect(reader.namesOf({ ...GOLF, id: 'event-gone' }, ['slot-golf'])).resolves.toEqual([]);
    expect(deps.games.slotParticipants).not.toHaveBeenCalled();
  });
});
