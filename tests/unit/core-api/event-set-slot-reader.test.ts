import { expectDefined } from '../../support/expect-defined';
import { ContestType, LeaguePhase, SeasonSlotStatus, SeriesFormat, SlotKind, SlotPairing, StartPrecision, PlatformTierProfileLastTier, SportEventStatus, TemplateCoverageMode, TierProfileType, TierSetKind, TierSpread, type TierProfileLayout, type SetTemplateListing, type SportLeagueSeasonSlot } from '@poolmaster/shared/domain';
import type { SetChoiceSeasonSlot, SportEventSetSlot } from '@poolmaster/shared/db';
import { EventSetSlotReader } from '../../../packages/core-api/src/modules/events/event-set-slot-reader';
import { typeDefinitionOf } from '../../support/contest-type-definitions';

// Which of an event's slots hold a tier set (#2044), joined by id from its owners' answers (#3975).
// Each owner's own read is proved in its repository test, and the rule in tier-sets.test.

const LOCK = new Date('2026-09-13T17:00:00.000Z');

function seasonSlot(id: string, week: number): SetChoiceSeasonSlot {
  return {
    place: {
      id, startsAt: new Date(LOCK.getTime() + week * 86_400_000), label: null, isTestData: false, key: `WEEK_${String(week)}`, slotKind: SlotKind.WEEK, weekNumber: week,
      competitionOrderIndex: 0, phase: LeaguePhase.REGULAR,
    },
    slotDefinitionId: `definition-${String(week)}`,
    status: SeasonSlotStatus.SCHEDULED,
    locksAt: LOCK,
  };
}

const SEASON_SLOTS = new Map([['season-1', seasonSlot('season-1', 1)], ['season-2', seasonSlot('season-2', 2)]]);

function setSlot(id: string, seasonSlotId: string, over: Partial<SportEventSetSlot> = {}): SportEventSetSlot {
  return { id, sportEventId: 'event-1', seasonSlotId, eventStatus: SportEventStatus.DRAFT, tierSettings: null, ownGroups: null, salaryCap: null, ...over };
}

const TIERED: SetTemplateListing = { templateId: 'tiered', coverageMode: TemplateCoverageMode.ONE_SLOT, typeDefinition: typeDefinitionOf(ContestType.TIERED) };
const CARD_WEEK_1: SetTemplateListing = { templateId: 'card', coverageMode: TemplateCoverageMode.ONE_SLOT, typeDefinition: typeDefinitionOf(ContestType.CLUTCH_CARD) };
const SALARY_CAP = 50_000;
const PROFILE: TierProfileLayout = { id: 'profile', type: TierProfileType.EQUAL_GROUPS, tierCount: 6, tierSize: 10, lastTier: PlatformTierProfileLastTier.ALL_REMAINING };
const GROUPS_OF_FOUR = { tierSize: 4, lastTier: PlatformTierProfileLastTier.ALL_REMAINING };

/** A Season slot whole, as an event's summary holds it. */
function shownSeasonSlot(id: string): SportLeagueSeasonSlot {
  const { place, ...facts } = expectDefined(SEASON_SLOTS.get(id), 'the Season slot');
  return {
    ...facts, id, key: place.key, slotKind: place.slotKind, weekNumber: place.weekNumber, startsAt: place.startsAt, isTestData: false, label: null, name: null, window: null, statusSetAt: null,
    startsAtPrecision: StartPrecision.DATE_TIME, endsAt: null, endsAtPrecision: null, seriesFormat: SeriesFormat.SINGLE_GAME, seriesGames: 1, pairing: SlotPairing.FIXED,
  };
}

function setup(slots: SportEventSetSlot[], seasonSlots = SEASON_SLOTS, listingsOfWeek1: SetTemplateListing[] = [CARD_WEEK_1]) {
  const findSetSlots = jest.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, slots.filter((slot) => slot.sportEventId === id)] as const)));
  const findSetChoiceSlots = jest.fn(async (ids: readonly string[]) => new Map([...seasonSlots].filter(([id]) => ids.includes(id))));
  const findListings = jest.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, id === 'definition-1' ? listingsOfWeek1 : [TIERED]] as const)));
  const findLayoutsByIds = jest.fn(async (ids: readonly string[]) => [PROFILE].filter((profile) => ids.includes(profile.id)));
  const reader = new EventSetSlotReader({ slots: { findSetSlots }, seasons: { findSetChoiceSlots }, templates: { findListings }, tierProfiles: { findLayoutsByIds } });
  return { reader, findSetSlots, findSetChoiceSlots, findListings, findLayoutsByIds };
}

describe('EventSetSlotReader', () => {
  it('answers an event\'s slots in play order, each holding the sets the templates that list its definition give it, with its salary cap', async () => {
    const { reader } = setup([setSlot('slot-2', 'season-2', { salaryCap: SALARY_CAP }), setSlot('slot-1', 'season-1')]);

    const held = { seasonSlotStatus: SeasonSlotStatus.SCHEDULED, locksAt: LOCK, tierSettings: null, ownGroups: null };
    expect((await reader.findTierSlots(['event-1'])).get('event-1')).toEqual([
      { id: 'slot-1', sportEventId: 'event-1', seasonSlotId: 'season-1', slotDefinitionId: 'definition-1', holdsTierSet: false, isTierSetSlot: false, holdsPlayerSet: true, salaryCap: null, ...held },
      { id: 'slot-2', sportEventId: 'event-1', seasonSlotId: 'season-2', slotDefinitionId: 'definition-2', holdsTierSet: true, isTierSetSlot: true, holdsPlayerSet: false, salaryCap: SALARY_CAP, ...held },
    ]);
  });

  it('answers a release its event\'s slots on the Season slots it is handed, with each salary cap and lock, asking for no Season slot and no layout', async () => {
    const { reader, findSetChoiceSlots, findLayoutsByIds } = setup([setSlot('slot-1', 'season-1'), setSlot('slot-2', 'season-2', { salaryCap: SALARY_CAP, tierSettings: { platformTierProfileId: 'profile', spread: TierSpread.FIXED_SIZE }, ownGroups: GROUPS_OF_FOUR })]);

    const slots = await reader.findReleaseTierSlots('event-1', [shownSeasonSlot('season-1'), shownSeasonSlot('season-2')]);

    expect(slots.map((slot) => [slot.id, slot.isTierSetSlot, slot.salaryCap, slot.locksAt])).toEqual([['slot-1', false, null, LOCK], ['slot-2', true, SALARY_CAP, LOCK]]);
    expect([findSetChoiceSlots.mock.calls, findLayoutsByIds.mock.calls]).toEqual([[], []]);
  });

  it('answers a tier slot\'s status and lock from its Season slot and how its set was last tiered, reading no tier profile, null for a slot never tiered', async () => {
    const tierSettings = { platformTierProfileId: 'profile', spread: TierSpread.FIXED_SIZE };
    const { reader, findLayoutsByIds } = setup([setSlot('slot-1', 'season-1'), setSlot('slot-2', 'season-2', { tierSettings, ownGroups: GROUPS_OF_FOUR })]);

    const slots = (await reader.findTierSlots(['event-1'])).get('event-1') ?? [];

    expect(slots.map((slot) => [slot.id, slot.seasonSlotStatus, slot.locksAt, slot.tierSettings, slot.ownGroups])).toEqual([
      ['slot-1', SeasonSlotStatus.SCHEDULED, LOCK, null, null],
      ['slot-2', SeasonSlotStatus.SCHEDULED, LOCK, tierSettings, GROUPS_OF_FOUR],
    ]);
    expect(findLayoutsByIds).not.toHaveBeenCalled();
  });

  it('shows each slot\'s layout from the profile it was tiered with and the slot\'s own groups, null for a slot never tiered, on the Season slots it is handed, reading none itself', async () => {
    const { reader, findSetChoiceSlots } = setup([setSlot('slot-2', 'season-2', { tierSettings: { platformTierProfileId: 'profile', spread: TierSpread.FIXED_SIZE }, ownGroups: GROUPS_OF_FOUR }), setSlot('slot-1', 'season-1')]);

    const shown = await reader.findShownTierSlots(new Map([['event-1', [shownSeasonSlot('season-1'), shownSeasonSlot('season-2')]], ['slotless', []]]));

    expect(shown.get('event-1')?.map((slot) => [slot.id, slot.holdsPlayerSet, slot.isTierSetSlot, slot.locksAt])).toEqual([['slot-1', true, false, LOCK], ['slot-2', false, true, LOCK]]);
    expect(shown.get('event-1')?.map((slot) => slot.tierLayout)).toEqual([null, expect.objectContaining({ platformTierProfileId: 'profile', tierSize: 4, spread: TierSpread.FIXED_SIZE })]);
    expect(shown.get('slotless')).toEqual([]);
    expect(findSetChoiceSlots).not.toHaveBeenCalled();
  });

  it('keeps a released event\'s built slot as its tier-set slot over the listed one, by the status the slot\'s own row carries', async () => {
    const built = { tierSettings: { platformTierProfileId: 'profile', spread: null }, eventStatus: SportEventStatus.SCHEDULED };
    const { reader } = setup([setSlot('slot-1', 'season-1', built), setSlot('slot-2', 'season-2', { eventStatus: SportEventStatus.SCHEDULED })]);

    expect((await reader.findTierSlots(['event-1'])).get('event-1')?.map((slot) => [slot.id, slot.isTierSetSlot])).toEqual([['slot-1', true], ['slot-2', false]]);
  });

  it('asks each owner once for several events, and answers none for an event covering no slot', async () => {
    const { reader, findSetSlots, findSetChoiceSlots, findListings, findLayoutsByIds } = setup([setSlot('slot-1', 'season-1'), setSlot('slot-2', 'season-2', { sportEventId: 'event-2' })]);

    const slots = await reader.findTierSlots(['event-1', 'event-2', 'slotless']);

    expect([...slots].map(([id, each]) => [id, each.length])).toEqual([['event-1', 1], ['event-2', 1], ['slotless', 0]]);
    expect([findSetSlots, findSetChoiceSlots, findListings, findLayoutsByIds].map((read) => read.mock.calls.length)).toEqual([1, 1, 1, 0]);
  });

  it('names the one slot of an event as a contest\'s team set, asking neither its Season slot nor its templates, and leaves out an event with none', async () => {
    const { reader, findSetSlots, findSetChoiceSlots, findListings } = setup([setSlot('slot-1', 'season-1', { salaryCap: SALARY_CAP })]);

    const chosen = await reader.findContestSetSlots(['event-1', 'slotless'], { coveredSlotDefinitionIds: ['definition-1'], setKind: TierSetKind.FIELD });

    expect([...chosen]).toEqual([['event-1', { id: 'slot-1', sportEventId: 'event-1', seasonSlotId: 'season-1', salaryCap: SALARY_CAP }]]);
    expect(findSetSlots).toHaveBeenCalledTimes(1);
    expect([findSetChoiceSlots.mock.calls.flat(2), findListings.mock.calls.flat(2)]).toEqual([[], []]);
  });

  it('names an event of several slots\' covered slot that holds a team set, else its tier-set slot, and a player set only of a covered slot, even on an event of one', async () => {
    const twoSlots = [setSlot('slot-1', 'season-1', { sportEventId: 'two' }), setSlot('slot-2', 'season-2', { sportEventId: 'two' })];
    const { reader } = setup([...twoSlots, setSlot('sole', 'season-2')]);
    const chosenBy = async (setKind: TierSetKind, ...coveredSlotDefinitionIds: string[]) => [...await reader.findContestSetSlots(['two', 'event-1'], { coveredSlotDefinitionIds, setKind })].map(([, slot]) => slot.id);

    await expect(chosenBy(TierSetKind.FIELD, 'definition-1', 'definition-2')).resolves.toEqual(['slot-2', 'sole']);
    await expect(chosenBy(TierSetKind.FIELD)).resolves.toEqual(['slot-2', 'sole']);
    await expect(chosenBy(TierSetKind.PLAYER, 'definition-1')).resolves.toEqual(['slot-1']);
    await expect(chosenBy(TierSetKind.PLAYER, 'definition-2')).resolves.toEqual([]);
  });

  it('answers each contest asked about by what it covers, in the order asked, reading the Season slots of the events of several slots alone', async () => {
    const twoSlots = [setSlot('slot-1', 'season-1', { sportEventId: 'two' }), setSlot('slot-2', 'season-2', { sportEventId: 'two' })];
    const { reader, findSetSlots, findSetChoiceSlots } = setup([...twoSlots, setSlot('sole', 'season-2')], SEASON_SLOTS, [TIERED]);
    const ask = (sportEventId: string, ...coveredSlotDefinitionIds: string[]) => ({ sportEventId, coveredSlotDefinitionIds, setKind: TierSetKind.FIELD });

    const chosen = await reader.findSetSlotOfEach([ask('two', 'definition-2'), ask('event-1', 'definition-2'), ask('two', 'definition-1'), ask('slotless')]);

    expect(chosen.map((slot) => slot?.id)).toEqual(['slot-2', 'sole', 'slot-1', undefined]);
    expect(findSetSlots.mock.calls).toEqual([[['two', 'event-1', 'slotless']]]);
    expect(findSetChoiceSlots.mock.calls).toEqual([[['season-1', 'season-2']]]);
  });

  it('fails on an event slot whose Season slot is not answered, rather than leaving the slot out of its event', async () => {
    const { reader } = setup([setSlot('slot-1', 'season-1')], new Map());

    await expect(reader.findTierSlots(['event-1'])).rejects.toThrow('The Season slot season-1 an event slot names was not found.');
  });
});
