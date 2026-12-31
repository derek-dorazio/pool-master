import { expect } from '@jest/globals';
import { choosePlayerSetSlots, contestPlayerSetSlot, contestSetChoice, tierSetKindOf, duePlayerSetSlots, contestTierSetSlot, eventSlotSets, isSlotSetEditable, isTierSetEditable, picksFromSeasonPool, SeasonSlotStatus, seasonPoolOf, setSalaryCap, ContestType, SportEventStatus, TemplateCoverageMode, tierSetContestTypes, TierSetKind, tierSetSlotOf, type TierSetTemplateListing } from '@poolmaster/shared/domain';

const oneSlot = { templateId: 'tiered-one-slot', coverageMode: TemplateCoverageMode.ONE_SLOT };
const allListed = { templateId: 'tiered-whole-playoffs', coverageMode: TemplateCoverageMode.ALL_LISTED };
const fromSlot = { templateId: 'budget-from-slot', coverageMode: TemplateCoverageMode.FROM_SLOT };
const DRAFT = { status: SportEventStatus.DRAFT };
/** An event slot listed by these tiered templates. */
const slot = (key: string, tieredTemplates: readonly TierSetTemplateListing[] = [], storesSet = false) => ({
  key,
  templates: tieredTemplates.map((template) => ({ ...template, contestType: ContestType.TIERED })),
  storesSet,
});
type TestSlot = ReturnType<typeof slot>;
const tierSetSlotAmong = (slots: readonly TestSlot[], event: { status: SportEventStatus }) => eventSlotSets(slots, event).find((each) => each.isTierSetSlot)?.slot;
const slotsHoldingTierSet = (slots: readonly TestSlot[], event: { status: SportEventStatus }) => eventSlotSets(slots, event).filter((each) => each.holdsTierSet).map((each) => each.slot);


const NOW = new Date('2027-01-10T18:00:00.000Z');

describe('eventSlotSets: the tier-set slot', () => {
  it('picks the first slot in play order that a tiered or budget template lists, past a play-in no such template covers', () => {
    const [playIn, roundOf64, roundOf32] = [slot('PLAY_IN'), slot('ROUND_OF_64', [oneSlot]), slot('ROUND_OF_32', [oneSlot])];

    expect(tierSetSlotAmong([playIn, roundOf64, roundOf32], DRAFT)).toBe(roundOf64);
  });

  it('picks the first slot in play order when no tiered or budget template lists any of them', () => {
    const [semifinal, final] = [slot('SEMIFINAL'), slot('FINAL')];

    expect(tierSetSlotAmong([semifinal, final], DRAFT)).toBe(semifinal);
  });

  it('picks no slot for an event covering none', () => {
    expect(tierSetSlotAmong([], DRAFT)).toBeUndefined();
  });

  it('keeps the slot whose set was built when no template chooses it any longer: its template switched off, or the slot taken off its list', () => {
    const switchedOff = [slot('PLAY_IN'), slot('ROUND_OF_64', [], true), slot('ROUND_OF_32')];
    const takenOff = [slot('PLAY_IN'), slot('ROUND_OF_64', [], true), slot('ROUND_OF_32', [oneSlot])];

    expect([tierSetSlotAmong(switchedOff, DRAFT), tierSetSlotAmong(takenOff, DRAFT)]).toEqual([switchedOff[1], takenOff[1]]);
  });

  it('moves to the slot the templates choose first when a built later slot is still chosen: that slot keeps its own set', () => {
    const slots = [slot('ROUND_OF_64', [oneSlot]), slot('ROUND_OF_32', [oneSlot], true)];

    expect([tierSetSlotAmong(slots, DRAFT), slotsHoldingTierSet(slots, DRAFT)]).toEqual([slots[0], slots]);
  });

  it('keeps a released event\'s built tier-set slot when a template newly lists an earlier slot, which holds no set, while a draft moves to the earlier one', () => {
    const slots = [slot('ROUND_OF_64', [oneSlot]), slot('ROUND_OF_32', [oneSlot], true), slot('SWEET_16', [oneSlot], true)];

    for (const status of [SportEventStatus.SCHEDULED, SportEventStatus.IN_PROGRESS, SportEventStatus.COMPLETED]) {
      expect([tierSetSlotAmong(slots, { status }), slotsHoldingTierSet(slots, { status })]).toEqual([slots[1], [slots[1], slots[2]]]);
    }
    expect([tierSetSlotAmong(slots, DRAFT), slotsHoldingTierSet(slots, DRAFT)]).toEqual([slots[0], slots]);
  });

  it('moves a released event that never built a set to the slot the templates choose first', () => {
    const slots = [slot('ROUND_OF_64', [oneSlot]), slot('ROUND_OF_32', [oneSlot])];

    expect(tierSetSlotAmong(slots, { status: SportEventStatus.SCHEDULED })).toBe(slots[0]);
  });

  it('stays on the slot the templates choose while it stores a set, whatever an earlier slot stores', () => {
    const slots = [slot('PLAY_IN', [], true), slot('ROUND_OF_64', [oneSlot], true)];

    expect([tierSetSlotAmong(slots, DRAFT), slotsHoldingTierSet(slots, DRAFT)]).toEqual([slots[1], [slots[1]]]);
  });
});

describe('eventSlotSets: the slots holding a tier set', () => {
  it('gives a set to every slot a one-slot or from-slot tiered or budget template lists, in play order, since a contest may start at each, and none to a play-in no such template covers', () => {
    const [playIn, roundOf64, roundOf32, sweet16] = [slot('PLAY_IN'), slot('ROUND_OF_64', [oneSlot]), slot('ROUND_OF_32'), slot('SWEET_16', [fromSlot])];

    expect(slotsHoldingTierSet([playIn, roundOf64, roundOf32, sweet16], DRAFT)).toEqual([roundOf64, sweet16]);
  });

  it('gives a set only to the first slot a whole-playoffs tiered template lists, since its one contest covers every listed slot from there', () => {
    const rounds = ['ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'FINAL'].map((key) => slot(key, [allListed]));

    expect(slotsHoldingTierSet(rounds, DRAFT)).toEqual([rounds[0]]);
  });

  it('gives a later slot a set when a one-slot template lists it beside a whole-playoffs template that starts earlier', () => {
    const [quarterfinal, semifinal, final] = [slot('QUARTERFINAL', [allListed]), slot('SEMIFINAL', [allListed]), slot('FINAL', [allListed, oneSlot])];

    expect(slotsHoldingTierSet([quarterfinal, semifinal, final], DRAFT)).toEqual([quarterfinal, final]);
  });

  it('gives a set to the first slot alone when no tiered or budget template lists any, and to none for an event covering no slot', () => {
    const [semifinal, final] = [slot('SEMIFINAL'), slot('FINAL')];

    expect([slotsHoldingTierSet([semifinal, final], DRAFT), slotsHoldingTierSet([], DRAFT)]).toEqual([[semifinal], []]);
  });

  it('gives a kept tier-set slot the set alone before it, so a sync never builds an earlier slot that would take over, and keeps the listed slots after it', () => {
    const switchedOff = [slot('PLAY_IN'), slot('ROUND_OF_64', [], true), slot('ROUND_OF_32')];
    const listedAround = [slot('PLAY_IN', [oneSlot]), slot('ROUND_OF_64', [], true), slot('ROUND_OF_32', [oneSlot])];

    expect([slotsHoldingTierSet(switchedOff, DRAFT), slotsHoldingTierSet(listedAround, DRAFT)]).toEqual([[switchedOff[1]], [listedAround[1], listedAround[2]]]);
    expect(tierSetSlotAmong(listedAround, DRAFT)).toBe(listedAround[1]);
  });
});

describe('tierSetContestTypes', () => {
  it('names the tiered roster and the budget pick as the contest types that pick from a team set, and the Clutch Card as the one that picks from a player set', () => {
    expect([...tierSetContestTypes(TierSetKind.FIELD)].sort()).toEqual([ContestType.BUDGET_PICK, ContestType.TIERED].sort());
    expect(tierSetContestTypes(TierSetKind.PLAYER)).toEqual([ContestType.CLUTCH_CARD]);
  });
});

describe('isSlotSetEditable', () => {
  it('lets a slot\'s team set change by the lock rule, and never its player set, which is built from ratings and kept as built (#2054)', () => {
    const draft = { status: SportEventStatus.DRAFT };
    const slot = { isTierSetSlot: true, locksAt: null };

    expect([isSlotSetEditable(draft, slot, TierSetKind.FIELD, NOW), isSlotSetEditable(draft, slot, TierSetKind.PLAYER, NOW)]).toEqual([true, false]);
  });
});

describe('isTierSetEditable', () => {
  it('lets the tier-set slot\'s set change while its event is a draft, and locks it once the event is released, whatever its slot\'s lock', () => {
    const slot = { isTierSetSlot: true, locksAt: null };

    expect([isTierSetEditable({ status: SportEventStatus.DRAFT }, slot, NOW), isTierSetEditable({ status: SportEventStatus.SCHEDULED }, slot, NOW)]).toEqual([true, false]);
  });

  it('lets another slot\'s set change until that slot\'s lock passes, at the lock itself too, and while it has no lock yet, whatever its event\'s or slot\'s status (#3043, #3078)', () => {
    const released = { status: SportEventStatus.SCHEDULED };

    expect([
      isTierSetEditable(released, { isTierSetSlot: false, locksAt: null }, NOW),
      isTierSetEditable(released, { isTierSetSlot: false, locksAt: new Date(NOW.getTime() + 1) }, NOW),
      isTierSetEditable(released, { isTierSetSlot: false, locksAt: NOW }, NOW),
      isTierSetEditable(released, { isTierSetSlot: false, locksAt: new Date(NOW.getTime() - 1) }, NOW),
    ]).toEqual([true, true, false, false]);
  });
});

describe('tierSetSlotOf', () => {
  it('finds the slot marked as its event\'s tier-set slot, and none for an event covering no slot', () => {
    const playIn = { id: 'play-in', isTierSetSlot: false };
    const roundOf64 = { id: 'round-of-64', isTierSetSlot: true };

    expect([tierSetSlotOf([playIn, roundOf64]), tierSetSlotOf<typeof playIn>([])]).toEqual([roundOf64, undefined]);
  });
});

describe('contestTierSetSlot', () => {
  const roundOf64 = { id: 'round-of-64', slotDefinitionId: 'def-r64', holdsTierSet: true, isTierSetSlot: true };
  const roundOf32 = { id: 'round-of-32', slotDefinitionId: 'def-r32', holdsTierSet: false, isTierSetSlot: false };
  const sweet16 = { id: 'sweet-16', slotDefinitionId: 'def-s16', holdsTierSet: true, isTierSetSlot: false };
  const slots = [roundOf64, roundOf32, sweet16];

  it('picks the first slot a contest covers that holds a set, so a Sweet 16 contest reads the Sweet 16 set, not the event\'s first', () => {
    expect([contestTierSetSlot(slots, ['def-r32', 'def-s16']), contestTierSetSlot(slots, ['def-r64', 'def-s16'])]).toEqual([sweet16, roundOf64]);
  });

  it('falls back to the event\'s tier-set slot for a contest that covers no slot holding a set, and to none for an event with no slot', () => {
    expect([contestTierSetSlot(slots, ['def-r32']), contestTierSetSlot<typeof sweet16>([], ['def-s16'])]).toEqual([roundOf64, undefined]);
  });
});

describe('eventSlotSets: kinds of set', () => {
  it('keeps the slots\' play order, and reads a tiered listing for the tier set and a player-pick listing for the player set alone', () => {
    const [first, second] = [slot('WILD_CARD'), slot('DIVISIONAL', [oneSlot])];
    const card = { ...first, templates: [{ ...oneSlot, templateId: 'clutch-card', contestType: ContestType.CLUTCH_CARD }] };

    expect(eventSlotSets([card, second], DRAFT)).toEqual([
      { slot: card, holdsTierSet: false, isTierSetSlot: false, holdsPlayerSet: true },
      { slot: second, holdsTierSet: true, isTierSetSlot: true, holdsPlayerSet: false },
    ]);
  });
});

describe('choosePlayerSetSlots', () => {
  const clutchFromSlot = { templateId: 'clutch-card', coverageMode: TemplateCoverageMode.FROM_SLOT };
  const playerSlot = (key: string, playerSetTemplates: readonly TierSetTemplateListing[] = []) => ({ key, playerSetTemplates });

  it('gives a player set to every slot a Clutch Card template may start at', () => {
    const slots = [playerSlot('WILD_CARD', [clutchFromSlot]), playerSlot('DIVISIONAL', [clutchFromSlot]), playerSlot('CONFERENCE', [clutchFromSlot]), playerSlot('SUPER_BOWL', [clutchFromSlot])];

    expect(choosePlayerSetSlots(slots)).toEqual(slots);
  });

  it('gives no slot a player set when no player-pick template lists one: unlike a team set, there is no fallback slot', () => {
    expect(choosePlayerSetSlots([playerSlot('WILD_CARD'), playerSlot('DIVISIONAL')])).toEqual([]);
  });

  it('gives a whole-playoffs template only its first listed slot, which is the one its contest starts at', () => {
    const wholePlayoffs = { templateId: 'clutch-card-whole', coverageMode: TemplateCoverageMode.ALL_LISTED };
    const slots = [playerSlot('WILD_CARD', [wholePlayoffs]), playerSlot('DIVISIONAL', [wholePlayoffs])];

    expect(choosePlayerSetSlots(slots)).toEqual([slots[0]]);
  });
});

describe('duePlayerSetSlots', () => {
  const playerSetSlot = (id: string, seasonSlotStatus: SeasonSlotStatus, holdsPlayerSet = true, locksAt: Date | null = null) => ({ id, seasonSlotId: `season-${id}`, seasonSlotStatus, holdsPlayerSet, locksAt });
  const LOCKED = new Date(NOW.getTime() - 60_000);
  const released = { status: SportEventStatus.SCHEDULED };

  it('makes a released event\'s first slot due its set at once: the teams entering it are the whole field', () => {
    const slots = [playerSetSlot('wild-card', SeasonSlotStatus.SCHEDULED), playerSetSlot('divisional', SeasonSlotStatus.SCHEDULED)];

    expect(duePlayerSetSlots(released, slots, new Set(), null, NOW)).toEqual([slots[0]]);
  });

  it('makes the slot after a completed one due its set once the ratings are as of that slot, and not the slot after that, whose entrants are not known yet', () => {
    const slots = [playerSetSlot('wild-card', SeasonSlotStatus.COMPLETED), playerSetSlot('divisional', SeasonSlotStatus.SCHEDULED), playerSetSlot('conference', SeasonSlotStatus.SCHEDULED)];

    expect(duePlayerSetSlots({ status: SportEventStatus.IN_PROGRESS }, slots, new Set(['wild-card']), 'season-wild-card', NOW)).toEqual([slots[1]]);
  });

  it('leaves the slot after a completed one unbuilt on ratings as of any other slot, or at a release: they predate the slot before', () => {
    const slots = [playerSetSlot('wild-card', SeasonSlotStatus.COMPLETED), playerSetSlot('divisional', SeasonSlotStatus.SCHEDULED)];
    const inProgress = { status: SportEventStatus.IN_PROGRESS };

    expect([duePlayerSetSlots(inProgress, slots, new Set(['wild-card']), 'season-week-18', NOW), duePlayerSetSlots(inProgress, slots, new Set(['wild-card']), null, NOW)]).toEqual([[], []]);
  });

  it('never makes a slot that holds a set due again: a set once built is kept', () => {
    const slots = [playerSetSlot('wild-card', SeasonSlotStatus.SCHEDULED)];

    expect(duePlayerSetSlots(released, slots, new Set(['wild-card']), null, NOW)).toEqual([]);
  });

  it('makes no slot due whose lock has passed, though the feed still calls it scheduled, one cancelled, or one that no player-pick template starts at (#3078)', () => {
    const slots = [playerSetSlot('wild-card', SeasonSlotStatus.SCHEDULED, true, LOCKED), playerSetSlot('bye', SeasonSlotStatus.CANCELLED), playerSetSlot('divisional', SeasonSlotStatus.SCHEDULED, false)];

    expect(duePlayerSetSlots(released, slots, new Set(), null, NOW)).toEqual([]);
  });

  it('makes no slot due while the event is a draft, or once it has finished or been cancelled', () => {
    const slots = [playerSetSlot('wild-card', SeasonSlotStatus.SCHEDULED)];

    expect([SportEventStatus.DRAFT, SportEventStatus.COMPLETED, SportEventStatus.CANCELLED].map((status) => duePlayerSetSlots({ status }, slots, new Set(), null, NOW))).toEqual([[], [], []]);
  });
});

describe('tierSetKindOf and contestSetChoice', () => {
  it('reads a Clutch Card from its player set and a tiered or budget contest from its team set, and names no set for a contest type that picks from none', () => {
    expect([ContestType.CLUTCH_CARD, ContestType.TIERED, ContestType.BUDGET_PICK, ContestType.RANDOM_DRAW].map(tierSetKindOf)).toEqual([TierSetKind.PLAYER, TierSetKind.FIELD, TierSetKind.FIELD, null]);
    expect([contestSetChoice(ContestType.CLUTCH_CARD, ['final']), contestSetChoice(ContestType.TIERED, ['final'])]).toEqual([
      { coveredSlotDefinitionIds: ['final'], setKind: TierSetKind.PLAYER },
      { coveredSlotDefinitionIds: ['final'], setKind: TierSetKind.FIELD },
    ]);
    expect([contestSetChoice(ContestType.RANDOM_DRAW, ['final']), contestSetChoice(ContestType.PICK_EM, ['final'])]).toEqual([null, null]);
  });
});

describe('contestPlayerSetSlot', () => {
  const playerSlot = (slotDefinitionId: string, holdsPlayerSet: boolean) => ({ slotDefinitionId, holdsPlayerSet });

  it('picks the first covered slot in play order that holds a player set, past a covered slot that holds none', () => {
    const slots = [playerSlot('wild-card', false), playerSlot('divisional', true), playerSlot('conference', true)];

    expect(contestPlayerSetSlot(slots, ['wild-card', 'divisional', 'conference'])).toBe(slots[1]);
  });

  it('picks no slot when no covered slot holds a player set: unlike a team set, there is no fallback', () => {
    expect(contestPlayerSetSlot([playerSlot('wild-card', true), playerSlot('final', false)], ['final'])).toBeUndefined();
  });
});

describe('seasonPoolOf (#3075)', () => {
  const seasonTeams = [
    { participantId: 'team-tiered-priced', tiered: true, priced: true },
    { participantId: 'team-tiered-only', tiered: true, priced: false },
    { participantId: 'team-priced-only', tiered: false, priced: true },
    { participantId: 'team-no-row', tiered: false, priced: false },
  ];
  const idsOf = (teams: typeof seasonTeams) => teams.map((team) => team.participantId);
  const rowsOf = (teams: typeof seasonTeams) => teams.filter((team) => team.tiered || team.priced);

  it('names the Season teams holding no tier for a tiered contest, a price alone not counting, and is not valued', () => {
    expect(seasonPoolOf({ seasonTeamIds: idsOf(seasonTeams), rows: rowsOf(seasonTeams) }, ContestType.TIERED)).toEqual({ valued: false, unvaluedParticipantIds: ['team-priced-only', 'team-no-row'], outsideSeasonParticipantIds: [] });
  });

  it('names the Season teams holding no price for a budget contest, a tier alone not counting', () => {
    expect(seasonPoolOf({ seasonTeamIds: idsOf(seasonTeams), rows: rowsOf(seasonTeams) }, ContestType.BUDGET_PICK).unvaluedParticipantIds).toEqual(['team-tiered-only', 'team-no-row']);
  });

  it('is valued when every Season team holds the value its contest picks by and every valued row is a Season team\'s', () => {
    const valued = seasonTeams.slice(0, 1);
    expect(seasonPoolOf({ seasonTeamIds: idsOf(valued), rows: rowsOf(valued) }, ContestType.TIERED)).toEqual({ valued: true, unvaluedParticipantIds: [], outsideSeasonParticipantIds: [] });
  });

  it('is not valued when the set values a team that is not one of the Season\'s, naming it, and ignores such a row holding no value its contest picks by', () => {
    const valued = seasonTeams.slice(0, 1);
    const rows = [...rowsOf(valued), { participantId: 'team-unplaced-conference', tiered: true, priced: false }, { participantId: 'team-unpriced-stranger', tiered: false, priced: false }];
    expect(seasonPoolOf({ seasonTeamIds: idsOf(valued), rows }, ContestType.TIERED)).toEqual({ valued: false, unvaluedParticipantIds: [], outsideSeasonParticipantIds: ['team-unplaced-conference'] });
    expect(seasonPoolOf({ seasonTeamIds: idsOf(valued), rows }, ContestType.BUDGET_PICK)).toEqual({ valued: true, unvaluedParticipantIds: [], outsideSeasonParticipantIds: [] });
  });

  it('is not valued for a Season holding no teams, a league of players, whose pool would be empty', () => {
    expect(seasonPoolOf({ seasonTeamIds: [], rows: [{ participantId: 'golfer', tiered: true, priced: true }] }, ContestType.TIERED)).toEqual({ valued: false, unvaluedParticipantIds: [], outsideSeasonParticipantIds: ['golfer'] });
    expect(seasonPoolOf({ seasonTeamIds: [], rows: [] }, ContestType.TIERED).valued).toBe(false);
  });
});

describe('picksFromSeasonPool (#3075)', () => {
  it.each([ContestType.TIERED, ContestType.BUDGET_PICK])('is true for a %s contest covering a whole Season', (contestType) => {
    expect(picksFromSeasonPool(TemplateCoverageMode.SEASON, contestType)).toBe(true);
  });

  it('is false for a whole-Season random draw, whose pool needs no value, and for a tiered contest on one slot', () => {
    expect(picksFromSeasonPool(TemplateCoverageMode.SEASON, ContestType.RANDOM_DRAW)).toBe(false);
    expect(picksFromSeasonPool(TemplateCoverageMode.ONE_SLOT, ContestType.TIERED)).toBe(false);
    expect(picksFromSeasonPool(TemplateCoverageMode.FROM_SLOT, ContestType.BUDGET_PICK)).toBe(false);
  });
});

describe('setSalaryCap', () => {
  it('answers the cap a priced set is priced against, and null for a set not priced and for an event with no such set', () => {
    const pricing = { platformPricingProfileId: 'pricing-golf', salaryCap: 50_000, unit: 100, topSharePercent: 24, floorSharePercent: 12, steepness: 1 };
    expect(setSalaryCap({ pricing })).toBe(50_000);
    expect(setSalaryCap({ pricing: null })).toBeNull();
    expect(setSalaryCap(undefined)).toBeNull();
  });
});
