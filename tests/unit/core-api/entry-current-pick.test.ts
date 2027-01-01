/** An entry's one pick on the slot its contest's pages open on (#4380): which contests have one, and which picks count. */
import { expect } from '@jest/globals';
import { ContestType, PredictionVoidReason, type ContestCoveredSlot } from '@poolmaster/shared/domain';
import type { ContestEntrySeasonPrediction } from '@poolmaster/shared/db';
import { currentPickOf, currentPicksOf, type EntryCurrentPickDeps } from '../../../packages/core-api/src/modules/contests/entry-current-pick';
import { buildCoveredSlot, buildParticipant } from '../../factories';
import { typeDefinitionOf } from '../../support/contest-type-definitions';

const NOW = new Date('2026-10-04T20:00:00.000Z');
const at = (hours: number) => new Date(NOW.getTime() + hours * 60 * 60 * 1000);
const slot = (id: string, locksAt: Date): ContestCoveredSlot => buildCoveredSlot({ contestSeasonSlotId: `slot-${id}`, seasonSlotId: `season-${id}`, sportEventId: `event-${id}`, locksAt, startsAt: locksAt });
const WEEKS = [slot('week-1', at(-100)), slot('week-2', at(5)), slot('week-3', at(200))];

const pickOf = (contestEntryId: string, team: string | null, overrides: Partial<ContestEntrySeasonPrediction> = {}): ContestEntrySeasonPrediction => ({
  id: `pick-${contestEntryId}`, contestEntryId, sportEventRoundMatchId: 'match', sportEventParticipantId: team, fedSeasonSeatId: null, confidence: null,
  pickedAt: NOW, settled: null, void: null, createdAt: NOW, updatedAt: NOW, sportEventId: 'event-week-2', seasonSlotId: 'season-week-2', participantId: team === null ? null : `p-${team}`, ...overrides,
});

/** The reads over the picks given, noting each question asked. */
function reads(picks: ContestEntrySeasonPrediction[], { gone = [] }: { gone?: string[] } = {}): { deps: EntryCurrentPickDeps; asked: unknown[] } {
  const asked: unknown[] = [];
  return {
    asked,
    deps: {
      gamePicks: { findInSeasonSlots: async (entryIds, slotIds) => { asked.push(['picks', [...entryIds], [...slotIds]]); return picks; } },
      participants: { findByIds: async (ids) => { asked.push(['teams', ids]); return ids.filter((id) => !gone.includes(id)).map((id) => buildParticipant({ id, name: `Name of ${id}`, shortName: id.toUpperCase() })); } },
    },
  };
}

describe('currentPickOf', () => {
  const contest = { typeDefinition: typeDefinitionOf(ContestType.SURVIVOR), coveredSlots: WEEKS };

  it('answers the viewer\'s own entry\'s pick, null while it has none, and null with nothing read for another team\'s', async () => {
    const { deps, asked } = reads([pickOf('entry-1', 'packers')]);

    expect(await currentPickOf(deps, contest, 'entry-1', NOW)).toEqual({ contestSeasonSlotId: 'slot-week-2', team: 'Name of p-packers', teamShortName: 'P-PACKERS' });
    expect(await currentPickOf(deps, contest, 'entry-2', NOW)).toBeNull();
    asked.length = 0;
    expect(await currentPickOf(deps, contest, null, NOW)).toBeNull();
    expect(asked).toEqual([]);
  });
});

describe('currentPicksOf', () => {
  it('names each survivor entry\'s team on the slot the contest\'s pages open on, asking each read once for all of them', async () => {
    const { deps, asked } = reads([pickOf('entry-1', 'packers'), pickOf('entry-2', 'packers')]);

    const picks = await currentPicksOf(deps, { typeDefinition: typeDefinitionOf(ContestType.SURVIVOR), coveredSlots: WEEKS }, ['entry-1', 'entry-2', 'entry-3'], NOW);

    const packers = { contestSeasonSlotId: 'slot-week-2', team: 'Name of p-packers', teamShortName: 'P-PACKERS' };
    expect([...picks]).toEqual([['entry-1', packers], ['entry-2', packers]]);
    expect(asked).toEqual([['picks', ['entry-1', 'entry-2', 'entry-3'], ['season-week-2']], ['teams', ['p-packers']]]);
  });

  it('leaves out a voided pick and one whose team is gone, and reads no team when no pick is left', async () => {
    const voided = reads([pickOf('entry-1', 'packers', { void: { at: NOW, reason: PredictionVoidReason.GAME_POSTPONED } })]);
    expect([...await currentPicksOf(voided.deps, { typeDefinition: typeDefinitionOf(ContestType.SURVIVOR), coveredSlots: WEEKS }, ['entry-1'], NOW)]).toEqual([]);
    expect(voided.asked).toHaveLength(1);

    const gone = reads([pickOf('entry-1', 'packers')], { gone: ['p-packers'] });
    expect([...await currentPicksOf(gone.deps, { typeDefinition: typeDefinitionOf(ContestType.SURVIVOR), coveredSlots: WEEKS }, ['entry-1'], NOW)]).toEqual([]);
  });

  it.each([
    ['a contest with several picks a slot', ContestType.PICK_EM, WEEKS, ['entry-1']],
    ['a contest that picks a lineup', ContestType.TIERED, WEEKS, ['entry-1']],
    ['a viewer with no entry', ContestType.SURVIVOR, WEEKS, []],
    ['a contest covering no slot', ContestType.SURVIVOR, [], ['entry-1']],
  ])('reads nothing and names none for %s', async (_case, contestType, coveredSlots, ownEntryIds) => {
    const { deps, asked } = reads([pickOf('entry-1', 'packers')]);

    expect((await currentPicksOf(deps, { typeDefinition: typeDefinitionOf(contestType), coveredSlots }, ownEntryIds, NOW)).size).toBe(0);
    expect(asked).toEqual([]);
  });
});
