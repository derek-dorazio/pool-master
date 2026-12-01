import {
  getSportDefinition,
  ContestType,
  Sport,
} from '@poolmaster/shared/domain';
import { describe, expect, it } from 'vitest';
import type { ContestConfigTemplateDto, SportEventDto } from '@/lib/api';
import {
  createContestFormSchema,
  creatableContestTypes,
  defaultPresetOf,
  definitionOfEvent,
  formatChoicesFor,
  isCreatableContestType,
  leagueStartingFormatOf,
} from './create-contest-helpers';

/** The fields of an event the helpers read; the rest of the DTO plays no part. */
function event(fields: Pick<SportEventDto, 'id' | 'sport'> & Partial<Pick<SportEventDto, 'scoringFamily'>>): SportEventDto {
  return { participantType: 'INDIVIDUAL', scoringFamily: 'STROKE_PLAY', ...fields } as SportEventDto;
}

type Preset = Pick<ContestConfigTemplateDto, 'id' | 'isDefault'>;

function template(fields: Pick<ContestConfigTemplateDto, 'isDefault' | 'contestType' | 'sortOrder' | 'sportLeagueId'>): ContestConfigTemplateDto {
  return fields as ContestConfigTemplateDto;
}

describe('definitionOfEvent', () => {
  it('uses the sport\'s own definition until an event is chosen', () => {
    expect(definitionOfEvent(Sport.GOLF, undefined, '')).toBe(getSportDefinition(Sport.GOLF));
    expect(definitionOfEvent(Sport.GOLF, [event({ id: 'other', sport: Sport.GOLF })], 'missing')).toBe(getSportDefinition(Sport.GOLF));
  });
});

describe('formatChoicesFor', () => {
  it('offers the sport\'s formats in its definition\'s order, each with its card\'s icon and description', () => {
    const choices = formatChoicesFor(getSportDefinition(Sport.GOLF));

    expect(choices.map((choice) => choice.contestType)).toEqual([ContestType.TIERED, ContestType.BUDGET_PICK, ContestType.RANDOM_DRAW]);
    expect(choices[0]?.describe({ one: 'golfer', many: 'golfers' })).toBe(
      'Pick golfers from each of the event\'s tiers, so the favorites are spread across every entry.',
    );
    expect(choices.every((choice) => typeof choice.icon === 'object' || typeof choice.icon === 'function')).toBe(true);
  });

  it('offers every format a sport with an entry screen for each one plays, squares and survivor included', () => {
    expect(formatChoicesFor(getSportDefinition(Sport.FOOTBALL)).map((choice) => choice.contestType)).toEqual([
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

describe('isCreatableContestType', () => {
  it('accepts exactly the formats the page has a card for', () => {
    for (const contestType of Object.values(ContestType)) {
      expect(isCreatableContestType(contestType)).toBe(creatableContestTypes.includes(contestType as never));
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
  it('starts on the format of the sport league\'s first default by sort order', () => {
    const templates = [
      template({ isDefault: true, contestType: ContestType.TIERED, sortOrder: 2, sportLeagueId: 'f1' }),
      template({ isDefault: true, contestType: ContestType.BUDGET_PICK, sortOrder: 1, sportLeagueId: 'f1' }),
      template({ isDefault: false, contestType: ContestType.PICK_EM, sortOrder: 0, sportLeagueId: 'f1' }),
    ];

    expect(leagueStartingFormatOf(templates, () => true)).toBe(ContestType.BUDGET_PICK);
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
