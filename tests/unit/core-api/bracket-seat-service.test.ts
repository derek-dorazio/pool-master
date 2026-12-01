/**
 * A postseason's Season bracket seats (#2182): the feed's seeds and a root admin's choices through
 * the one writer, the empty-seat and unreadable-seat findings that follow them, and the refusals.
 */
import { expect, jest } from '@jest/globals';
import type { BracketMatchHolder, BracketSeatTeam, EventBracketSeats, FieldSeed } from '@poolmaster/shared/db';
import {
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  SlotKind,
  SlotPairing,
  SportEventParticipantStatus,
  SportEventStatus,
  type BracketSeat,
  type ProviderSyncFindingRaise,
  type SportEvent,
} from '@poolmaster/shared/domain';
import { BracketSeatService } from '../../../packages/core-api/src/modules/events/bracket-seat-service';

const EVENT_ID = 'event-1';
const LEAGUE_ID = 'league-1';

function seat(slotId: string, seedGroupId: string, seed: number, matchNumber: number, startingSideNumber: number, participantId: string | null = null): BracketSeat {
  return { seatId: `${slotId}-${seedGroupId}-${String(seed)}`, slotId, seedGroupId, seed, matchNumber, startingSideNumber, participantId };
}

/** A league-wide four-team playoff: 1 v 4 and 2 v 3 in the semifinal, the winners in the final. */
function playoff(seats: BracketSeat[]): EventBracketSeats {
  return {
    rounds: [
      { roundNumber: 1, seasonSlotId: 'SF', slotKind: SlotKind.SEMIFINAL, pairing: SlotPairing.FIXED },
      { roundNumber: 2, seasonSlotId: 'F', slotKind: SlotKind.FINAL, pairing: SlotPairing.FIXED },
    ],
    seats,
    seedGroups: [{ id: 'LEAGUE', name: 'League', conferenceId: null }],
    teamConferences: [],
  };
}

const EMPTY = [seat('SF', 'LEAGUE', 1, 1, 1), seat('SF', 'LEAGUE', 4, 1, 2), seat('SF', 'LEAGUE', 2, 2, 1), seat('SF', 'LEAGUE', 3, 2, 2)];
const ACTIVE = SportEventParticipantStatus.ACTIVE;
const FIELD = ['a', 'b', 'c', 'd'].map((team) => ({ id: `row-${team}`, participantId: team, status: ACTIVE }));

type FieldRow = { id: string; participantId: string; status: SportEventParticipantStatus; seedNumber?: number | null };

function harness(options: { seats: EventBracketSeats | null; status?: SportEventStatus; field?: readonly FieldRow[]; holders?: readonly BracketMatchHolder[] }) {
  const written: BracketSeatTeam[][] = [];
  const seeded: FieldSeed[][] = [];
  const raised: ProviderSyncFindingRaise[] = [];
  const resolved: { kind: string }[] = [];
  const event = { id: EVENT_ID, sportLeagueId: LEAGUE_ID, status: options.status ?? SportEventStatus.DRAFT } as SportEvent;
  const service = new BracketSeatService({
    sportEvents: { findById: () => Promise.resolve(event) },
    seats: {
      findForEvent: () => Promise.resolve(options.seats),
      findMatchHolders: (seasonSlotIds, mappingId) => Promise.resolve((options.holders ?? []).filter((holder) => mappingId === 'mapping' && seasonSlotIds.includes(holder.seasonSlotId))),
      setTeams: (teams, seeds = []) => {
        written.push([...teams]);
        seeded.push([...seeds]);
        return Promise.resolve();
      },
    },
    field: { findBySportEvent: jest.fn(() => Promise.resolve((options.field ?? FIELD).map((row) => ({ ...row, sportEventId: EVENT_ID })))) as never },
    findings: {
      raise: (raises) => {
        raised.push(...raises);
        return Promise.resolve();
      },
      resolveOfEvent: (subject) => {
        resolved.push(subject);
        return Promise.resolve(1);
      },
    },
  });
  return { service, event, written, seeded, raised, resolved };
}

describe('BracketSeatService', () => {
  it('answers the teams holding each match of the asked slots, by their feed ids at the league\'s provider, for the events sync to place a series by', async () => {
    const holders = [{ seasonSlotId: 'slot-1', teamFeedIds: ['1', '8'] as const }, { seasonSlotId: 'slot-9', teamFeedIds: ['2', '7'] as const }];
    const { service } = harness({ seats: null, holders });

    await expect(service.matchHolders(['slot-1'], 'mapping')).resolves.toEqual([holders[0]]);
  });

  it('raises one BRACKET_SEATS_EMPTY warning while the field is known and seats the feed does not seed are empty', async () => {
    const { service, event, raised } = harness({ seats: playoff(EMPTY) });

    const built = await service.seatedBracket(event, new Set());

    expect(built.kind).toBe('SEATED');
    expect(raised).toEqual([{
      kind: ProviderSyncFindingKind.BRACKET_SEATS_EMPTY, sportLeagueId: LEAGUE_ID, sportEventId: EVENT_ID,
      severity: ProviderSyncFindingSeverity.WARNING, providerId: null, providerValue: null, providerValueName: null,
    }]);
  });

  it('resolves the empty-seat warning once every seat holds a team, and raises nothing before the field is known', async () => {
    const full = harness({ seats: playoff(EMPTY.map((each, index) => ({ ...each, participantId: FIELD[index].participantId }))) });
    await full.service.seatedBracket(full.event, new Set());
    expect(full.raised).toEqual([]);
    expect(full.resolved.map((subject) => subject.kind)).toContain(ProviderSyncFindingKind.BRACKET_SEATS_EMPTY);

    const noField = harness({ seats: playoff(EMPTY), field: [] });
    await noField.service.seatedBracket(noField.event, new Set());
    expect(noField.raised).toEqual([]);
  });

  it('raises a BRACKET_SEATS_UNREADABLE error and loads no bracket when the seats fit no round', async () => {
    const { service, event, raised } = harness({ seats: playoff([...EMPTY, seat('SF', 'LEAGUE', 5, 3, 1)]) });

    const built = await service.seatedBracket(event, new Set());

    expect(built.kind).toBe('UNREADABLE');
    expect(raised.map((each) => [each.kind, each.severity])).toContainEqual([ProviderSyncFindingKind.BRACKET_SEATS_UNREADABLE, ProviderSyncFindingSeverity.ERROR]);
  });

  it('reads none for an event whose slots have no seats, and offers an empty slot to the dialog', async () => {
    const { service, event } = harness({ seats: null });

    expect(await service.seatedBracket(event, new Set())).toEqual({ kind: 'NONE' });
    expect(await service.slotSeats(EVENT_ID, 'SF')).toEqual({ seasonSlotId: 'SF', editable: false, groups: [], seats: [] });
  });

  it('writes a root admin\'s seats by the teams of the chosen field rows, answers the slot as it now stands, and resolves the warning once none is empty', async () => {
    const held: BracketSeat[] = EMPTY.map((each, index) => (each.seed === 3 ? each : { ...each, participantId: FIELD[index].participantId }));
    const { service, written, resolved } = harness({ seats: playoff(held) });

    const slot = await service.setSlotSeats(EVENT_ID, 'SF', [{ seatId: 'SF-LEAGUE-3', sportEventParticipantId: 'row-d' }], 'admin-1');

    expect(written).toEqual([[{ seatId: 'SF-LEAGUE-3', participantId: 'd' }]]);
    expect(slot.seats.find((each) => each.id === 'SF-LEAGUE-3')).toEqual({ id: 'SF-LEAGUE-3', seedGroupId: 'LEAGUE', seed: 3, matchNumber: 2, filled: true, sportEventParticipantId: 'row-d' });
    expect(slot.groups).toEqual([{ id: 'LEAGUE', name: 'League', choices: ['row-a', 'row-b', 'row-c', 'row-d'] }]);
    expect(resolved.map((subject) => subject.kind)).toEqual([ProviderSyncFindingKind.BRACKET_SEATS_EMPTY]);
  });

  it('gives each team an admin seats the seed of its seat on its field row, so seed tiers, the upset bonus and SEEDS_PRESENT read it', async () => {
    const held: BracketSeat[] = EMPTY.map((each, index) => (each.seed === 3 ? each : { ...each, participantId: FIELD[index].participantId }));
    const field = FIELD.map((row) => ({ ...row, seedNumber: row.participantId === 'a' ? 1 : null }));
    const { service, written, seeded } = harness({ seats: playoff(held), field });

    await service.setSlotSeats(EVENT_ID, 'SF', [{ seatId: 'SF-LEAGUE-3', sportEventParticipantId: 'row-d' }], 'admin-1');

    // One write: the seat's team and every seated row whose seed differs from its seat's (row-a already holds 1).
    expect(written).toHaveLength(1);
    expect(seeded).toEqual([[
      { sportEventParticipantId: 'row-b', seedNumber: 4 },
      { sportEventParticipantId: 'row-c', seedNumber: 2 },
      { sportEventParticipantId: 'row-d', seedNumber: 3 },
    ]]);
  });

  it('clears the field seed of a team an admin takes out of its seat, and moves a team\'s seed with it to its new seat', async () => {
    const held: BracketSeat[] = EMPTY.map((each, index) => ({ ...each, participantId: FIELD[index].participantId }));
    const field = FIELD.map((row) => ({ ...row, seedNumber: held.find((each) => each.participantId === row.participantId)?.seed ?? null }));
    const { service, seeded } = harness({ seats: playoff(held), field });

    // Seat 1 (row-a) is emptied; row-a was seed 1 and now holds no seat.
    await service.setSlotSeats(EVENT_ID, 'SF', [{ seatId: 'SF-LEAGUE-1', sportEventParticipantId: null }], 'admin-1');
    expect(seeded.at(-1)).toEqual([{ sportEventParticipantId: 'row-a', seedNumber: null }]);

    // row-b (seed 4) moves to seat 1, emptying seat 4: its seed follows it.
    await service.setSlotSeats(EVENT_ID, 'SF', [{ seatId: 'SF-LEAGUE-4', sportEventParticipantId: null }, { seatId: 'SF-LEAGUE-1', sportEventParticipantId: 'row-b' }], 'admin-1');
    expect(seeded.at(-1)).toEqual([{ sportEventParticipantId: 'row-a', seedNumber: null }, { sportEventParticipantId: 'row-b', seedNumber: 1 }]);
  });

  it('puts back a hand-set seat\'s seed on its team\'s field row on a sync whose feed sends that team none', async () => {
    const held: BracketSeat[] = EMPTY.map((each, index) => ({ ...each, participantId: FIELD[index].participantId }));
    const field = FIELD.map((row) => ({ ...row, seedNumber: null }));
    const { service, event, seeded } = harness({ seats: playoff(held), field });

    await service.seatedBracket(event, new Set());

    expect(seeded).toEqual([[
      { sportEventParticipantId: 'row-a', seedNumber: 1 },
      { sportEventParticipantId: 'row-b', seedNumber: 4 },
      { sportEventParticipantId: 'row-c', seedNumber: 2 },
      { sportEventParticipantId: 'row-d', seedNumber: 3 },
    ]]);
  });

  it('refuses seats on a released event, a slot that is none of the event\'s rounds, and a team that would hold two seats, writing nothing', async () => {
    const released = harness({ seats: playoff(EMPTY), status: SportEventStatus.SCHEDULED });
    await expect(released.service.setSlotSeats(EVENT_ID, 'SF', [{ seatId: 'SF-LEAGUE-1', sportEventParticipantId: 'row-a' }], 'admin-1'))
      .rejects.toMatchObject({ code: 'SPORT_EVENT_BRACKET_LOCKED', statusCode: 409 });

    const draft = harness({ seats: playoff(EMPTY) });
    await expect(draft.service.slotSeats(EVENT_ID, 'QF')).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND', statusCode: 404 });
    await expect(draft.service.setSlotSeats(EVENT_ID, 'SF', [
      { seatId: 'SF-LEAGUE-1', sportEventParticipantId: 'row-a' }, { seatId: 'SF-LEAGUE-2', sportEventParticipantId: 'row-a' },
    ], 'admin-1')).rejects.toMatchObject({ code: 'BRACKET_SEAT_TEAM_TAKEN', statusCode: 422 });
    expect([...released.written, ...draft.written]).toEqual([]);

    const unseated = harness({ seats: null });
    await expect(unseated.service.setSlotSeats(EVENT_ID, 'SF', [{ seatId: 'SF-LEAGUE-1', sportEventParticipantId: 'row-a' }], 'admin-1'))
      .rejects.toMatchObject({ code: 'BRACKET_SEAT_NOT_IN_SLOT', statusCode: 422 });
  });
});
