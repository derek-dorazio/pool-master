/**
 * Who a contest of an offering covers (#3453): the count Create contest shows, and the names behind
 * it. A contest that starts at a later round covers the teams still in, never the event's field.
 */
import { expect } from '@jest/globals';
import { MatchStatus, SlotKind, type BracketSeat, type SportEventRoundMatchStructure } from '@poolmaster/shared/domain';
import { OfferingParticipantsReader } from '../../../packages/core-api/src/modules/contest-management/offering-participants-reader';
import { buildContestOffering } from '../../factories';
import { bracketMatches } from '../../support/bracket-fixtures';
import { expectDefined } from '../../support/expect-defined';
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

/** A seat: on no match (a bye waiting out a reseeded round) unless the test starts it on one. */
function seat(slotId: string, participantId: string | null, start: { matchNumber: number; startingSideNumber: number } | null = null): BracketSeat {
  return { seatId: `${slotId}-${String(participantId)}-${String(start?.matchNumber ?? 0)}`, slotId, seedGroupId: null, seed: 1, matchNumber: start?.matchNumber ?? null, startingSideNumber: start?.startingSideNumber ?? null, participantId, teamSetAt: null };
}
/** The two teams on a first-round bye. */
const BYES = [seat(SEMIS, 'T1'), seat(SEMIS, 'T2')];

function readerOver(matches: readonly SportEventRoundMatchStructure[], bracketSeats: readonly BracketSeat[] = BYES) {
  const deps = {
    games: { slotParticipants: jest.fn(async (_season: string, ids: readonly string[]) => matches.filter((match) => ids.includes(match.slot.seasonSlotId))
      .flatMap((match) => match.sides.flatMap((side) => (side.sportEventParticipantId === null ? [] : [{ seasonSlotId: match.slot.seasonSlotId, participantId: side.sportEventParticipantId }])))) },
    seats: { findSlotSeats: jest.fn(async (ids: readonly string[]) => bracketSeats.filter((each) => ids.includes(each.slotId))) },
    participants: { findNamesInOrder: jest.fn(async (ids: readonly string[]) => [...ids].sort().map((id) => ({ id, name: `Team ${id}` }))) },
    field: { findFieldTeams: jest.fn(async (id: string) => (id === GOLF.id ? [{ id: 'row-1', participant: { id: 'amy', name: 'Amy' } }] : null)) },
  };
  return { deps, reader: new OfferingParticipantsReader(deps) };
}

const whole = buildContestOffering({ startingSlotId: WILD_CARD, seasonSlotIds: [WILD_CARD, SEMIS, FINAL] });
const fromSemis = buildContestOffering({ startingSlotId: SEMIS, seasonSlotIds: [SEMIS, FINAL] });
const finalOnly = buildContestOffering({ startingSlotId: FINAL, seasonSlotIds: [FINAL] });
/** The playoffs' three slots, with these games in them. */
const played = (matches: readonly SportEventRoundMatchStructure[]) => ({ seasonSlotIds: new Set([WILD_CARD, SEMIS, FINAL]), shapes: matches });

describe('OfferingParticipantsReader.counted', () => {
  const countsOf = async (matches: SportEventRoundMatchStructure[], bracketSeats: readonly BracketSeat[] = BYES) => {
    const { deps, reader } = readerOver(matches, bracketSeats);
    return { deps, counts: (await reader.counted(PLAYOFFS, [whole, fromSemis, finalOnly], played(matches))).map((offering) => offering.participantCount) };
  };

  it('counts the teams of the whole playoff once each with those on a bye, and gives a start whose teams are still to be decided no count', async () => {
    const { counts } = await countsOf(BEFORE);

    expect(counts).toEqual([6, null, null]);
  });

  it('counts only the teams still in for a contest starting at a later round, not the event\'s field, and still none for the final', async () => {
    const { counts } = await countsOf(AFTER);

    expect(counts).toEqual([6, 4, null]);
  });

  it('gives no count to a start whose round has no game yet, or only a cancelled one, though its byes are set', async () => {
    const { counts } = await countsOf([]);
    const { counts: calledOff } = await countsOf(AFTER.filter((match) => match.roundNumber === 2).map((match) => ({ ...match, status: MatchStatus.CANCELLED })));

    expect(counts).toEqual([null, null, null]);
    expect(calledOff).toEqual([null, null, null]);
  });

  it('gives no count while a later round\'s bye is not set, since setting it would add a team, and counts once that round\'s own games name everyone', async () => {
    const unset = [seat(SEMIS, 'T1'), seat(SEMIS, null)];

    expect((await countsOf(BEFORE, unset)).counts).toEqual([null, null, null]);
    expect((await countsOf(AFTER, unset)).counts).toEqual([6, 4, null]);
  });

  it('gives no count while a bye that starts on a later game is not set: no game sends that side a team', async () => {
    const [one, two] = [1, 2].map((startingSideNumber) => ({ matchNumber: 3, startingSideNumber }));
    // The first game's winner fills side 1; side 2 is the bye's.
    const fed = BEFORE.map((match) => (match.matchNumber === 1 ? { ...match, advancesToMatchId: 'm3', advancesToSideNumber: 1 } : match));

    expect((await countsOf(fed, [seat(SEMIS, null, expectDefined(two))])).counts).toEqual([null, null, null]);
    expect((await countsOf(fed, [seat(SEMIS, 'T1', expectDefined(two))])).counts).toEqual([5, null, null]);
    expect((await countsOf(fed, [seat(SEMIS, null, expectDefined(one)), seat(SEMIS, 'T1', expectDefined(two))])).counts).toEqual([5, null, null]);
  });

  it('counts a contest starting at the play-ins, as March Madness does at the First Four, though the seats their winners fill are empty: those teams are in the play-ins', async () => {
    // Four teams play in for two places, against two seeded teams.
    const playIns = shapes([['P1', 'P2'], ['P3', 'P4']], [['S1', null], ['S2', null]])
      .map((match) => (match.roundNumber === 1 ? { ...match, advancesToMatchId: `m${String(match.matchNumber + 2)}`, advancesToSideNumber: 1 } : match));
    const seats = [3, 4].flatMap((matchNumber) => [seat(SEMIS, null, { matchNumber, startingSideNumber: 1 }), seat(SEMIS, `S${String(matchNumber - 2)}`, { matchNumber, startingSideNumber: 2 })]);

    expect((await countsOf(playIns, seats)).counts).toEqual([6, null, null]);
  });

  it('counts every team of the groups for a full tournament, as the World Cup\'s is, whose knockout is an event of its own with its seats still empty', async () => {
    const groups = shapes([['A1', 'A2'], ['B1', 'B2']], []).filter((match) => match.roundNumber === 1);
    const { reader } = readerOver(groups, [seat(SEMIS, null, { matchNumber: 1, startingSideNumber: 1 }), seat(SEMIS, null)]);

    const tournament = await reader.counted(PLAYOFFS, [whole], { seasonSlotIds: new Set([WILD_CARD]), shapes: groups });

    expect(tournament.map((offering) => offering.participantCount)).toEqual([4]);
  });

  it('counts no team of a cancelled game\'s empty side as still to come', async () => {
    const { counts } = await countsOf([...AFTER, ...shapes([[null, null]], []).filter((match) => match.roundNumber === 1).map((match) => ({ ...match, status: MatchStatus.CANCELLED }))]);

    expect(counts).toEqual([6, 4, null]);
  });

  it('gives no count, not zero, while nobody is seated yet', async () => {
    const { reader } = readerOver([]);

    await expect(reader.counted(PLAYOFFS, [finalOnly], played([]))).resolves.toEqual([{ ...finalOnly, participantCount: null }]);
  });

  it('reads who is in the slots once for all the offerings that can be counted, no names, and nothing when none can be', async () => {
    const { deps } = await countsOf(AFTER);

    expect(deps.games.slotParticipants).toHaveBeenCalledTimes(1);
    expect(deps.games.slotParticipants).toHaveBeenCalledWith('nfl-2026', [WILD_CARD, SEMIS, FINAL]);
    expect(deps.seats.findSlotSeats).toHaveBeenCalledTimes(1);
    expect(deps.participants.findNamesInOrder).not.toHaveBeenCalled();
    const undecided = readerOver(BEFORE);
    await undecided.reader.counted(PLAYOFFS, [fromSemis, finalOnly], played(BEFORE));
    expect(undecided.deps.games.slotParticipants).not.toHaveBeenCalled();
  });

  it('counts the event\'s field for an event that plays no matches, reading nothing, and gives an empty field no count', async () => {
    const { deps, reader } = readerOver([]);

    expect((await reader.counted(GOLF, [whole], played([]))).map((offering) => offering.participantCount)).toEqual([156]);
    expect((await reader.counted({ ...GOLF, participantCount: 0 }, [whole], played([]))).map((offering) => offering.participantCount)).toEqual([null]);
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
