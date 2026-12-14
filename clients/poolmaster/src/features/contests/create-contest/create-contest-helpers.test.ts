import { ContestOpening, ContestType, Sport, TierSetKind } from '@poolmaster/shared/domain';
import { sportContestTypes } from '@/test/sport-play';
import { describe, expect, it } from 'vitest';
import type { ContestConfigTemplateDto } from '@/lib/api';
import {
  createContestFormSchema,
  creatableContestTypes,
  defaultPresetOf,
  formatChoicesFor,
  isCreatableContestType,
  leagueStartingFormatOf,
  pickSetOf,
} from './create-contest-helpers';
import { sportEventFixture, tierSetFixture } from '@/features/root-admin/sport-test-fixtures';

type Preset = Pick<ContestConfigTemplateDto, 'id' | 'isDefault'>;

function template(fields: Pick<ContestConfigTemplateDto, 'isDefault' | 'contestType' | 'sortOrder' | 'sportLeagueId'>): ContestConfigTemplateDto {
  return fields as ContestConfigTemplateDto;
}

describe('formatChoicesFor', () => {
  it('offers the sport\'s formats in the API\'s order, each with its card\'s icon and description', () => {
    const choices = formatChoicesFor(sportContestTypes(Sport.GOLF));

    expect(choices.map((choice) => choice.contestType)).toEqual([ContestType.TIERED, ContestType.BUDGET_PICK, ContestType.RANDOM_DRAW]);
    expect(choices[0]?.describe({ one: 'golfer', many: 'golfers' })).toBe(
      'Pick golfers from each of the event\'s tiers, so the favorites are spread across every entry.',
    );
    expect(choices.every((choice) => typeof choice.icon === 'object' || typeof choice.icon === 'function')).toBe(true);
  });

  it('offers every format a sport with an entry screen for each one plays, squares and survivor included', () => {
    expect(formatChoicesFor(sportContestTypes(Sport.FOOTBALL)).map((choice) => choice.contestType)).toEqual([
      ContestType.TIERED,
      ContestType.BUDGET_PICK,
      ContestType.RANDOM_DRAW,
      ContestType.PICK_EM,
      ContestType.BRACKET,
      ContestType.SURVIVOR,
      ContestType.SQUARES,
    ]);
  });
});

describe('the Clutch Card on create', () => {
  it('offers a Clutch Card card where the API offers the contest type, since its entries pick on the tiered entry screen', () => {
    const choices = formatChoicesFor([ContestType.TIERED, ContestType.CLUTCH_CARD]);

    expect(choices.map((choice) => choice.contestType)).toEqual([ContestType.TIERED, ContestType.CLUTCH_CARD]);
    expect(choices[1]?.describe({ one: 'team', many: 'teams' })).toMatch(/one star from each tier/);
  });

  it('reads a Clutch Card\'s tiers and picks per tier from the player set of the slot it starts at, as its opening row names, and a tiered contest\'s from the event\'s own tier-set slot', () => {
    const choice = { picksPerTier: 1, rosterSize: 4, countedScoresDefault: 4 };
    const event = sportEventFixture({
      tierCount: 6,
      tieredRosterChoices: [],
      contestOpenings: [
        { contestType: ContestType.TIERED, opening: ContestOpening.OPEN, tierSetKind: TierSetKind.FIELD, reason: null },
        { contestType: ContestType.CLUTCH_CARD, opening: ContestOpening.OPEN, tierSetKind: TierSetKind.PLAYER, reason: null },
      ],
      tierSets: [
        tierSetFixture({ seasonSlotId: 'slot-1' }),
        tierSetFixture({ seasonSlotId: 'slot-1', setKind: TierSetKind.PLAYER, isTierSetSlot: false, tierCount: 5, tieredRosterChoices: [] }),
        tierSetFixture({ seasonSlotId: 'slot-2', setKind: TierSetKind.PLAYER, isTierSetSlot: false, tierCount: 4, tieredRosterChoices: [choice] }),
      ],
    });

    expect(pickSetOf(event, ContestType.CLUTCH_CARD, 'slot-2')).toEqual({ tierCount: 4, tieredRosterChoices: [choice] });
    expect(pickSetOf(event, ContestType.CLUTCH_CARD, 'slot-3')).toEqual({ tierCount: 0, tieredRosterChoices: [] });
    expect(pickSetOf(event, ContestType.TIERED, 'slot-2')).toEqual({ tierCount: 6, tieredRosterChoices: [] });
  });
});

describe('isCreatableContestType', () => {
  it('accepts exactly the formats the page has a card for', () => {
    for (const contestType of Object.values(ContestType)) {
      expect(isCreatableContestType(contestType)).toBe(creatableContestTypes.some((creatable) => creatable === contestType));
    }
    expect(isCreatableContestType(ContestType.TIERED)).toBe(true);
  });
});

describe('defaultPresetOf', () => {
  const leagueDefault: Preset = { id: 'league', isDefault: true };
  const plain: Preset = { id: 'plain', isDefault: false };

  it('starts on the format\'s default ahead of a preset listed before it', () => {
    expect(defaultPresetOf([plain, leagueDefault])?.id).toBe('league');
  });

  it('starts on the first preset when none is a default, and on nothing when there are none', () => {
    expect(defaultPresetOf([plain])?.id).toBe('plain');
    expect(defaultPresetOf<Preset>([])).toBeUndefined();
  });
});

describe('leagueStartingFormatOf', () => {
  it('starts on the format of the first default the API lists, never a non-default and never re-sorting by sort order', () => {
    // The API lists defaults first, by sort order (#3140); a sort here would move BUDGET_PICK first.
    const templates = [
      template({ isDefault: true, contestType: ContestType.TIERED, sortOrder: 2, sportLeagueId: 'f1' }),
      template({ isDefault: true, contestType: ContestType.BUDGET_PICK, sortOrder: 1, sportLeagueId: 'f1' }),
      template({ isDefault: false, contestType: ContestType.PICK_EM, sortOrder: 0, sportLeagueId: 'f1' }),
    ];

    expect(leagueStartingFormatOf(templates, () => true)).toBe(ContestType.TIERED);
  });

  it('skips a format the event cannot take, and keeps the chosen format when the league has no default left', () => {
    const templates = [
      template({ isDefault: true, contestType: ContestType.BUDGET_PICK, sortOrder: 1, sportLeagueId: 'f1' }),
      template({ isDefault: true, contestType: ContestType.TIERED, sortOrder: 2, sportLeagueId: 'f1' }),
    ];

    expect(leagueStartingFormatOf(templates, (format) => format !== ContestType.BUDGET_PICK)).toBe(ContestType.TIERED);
    expect(leagueStartingFormatOf(templates, () => false)).toBeNull();
    expect(leagueStartingFormatOf([], () => true)).toBeNull();
  });
});

describe('createContestFormSchema', () => {
  it('asks for an event and a name before a contest can be created', () => {
    const result = createContestFormSchema.safeParse({ contestName: ' ', sportEventId: '' });
    const messages = result.success ? [] : result.error.issues.map((issue) => issue.message);

    expect(messages).toContain('Contest name is required.');
    expect(messages).toContain('Choose an event for the contest.');
  });
});
