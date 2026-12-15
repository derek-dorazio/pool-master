import { formText } from '@/features/shared/ui/form-text';
import { displayString } from '@poolmaster/shared/display-strings';
import type { LucideIcon } from 'lucide-react';
import { z } from 'zod';
import type { ContestConfigTemplateDto, SportEventDto } from '@/lib/api';
import type { CreateContestRequest } from '@poolmaster/shared/dto';
import {
  ContestType,
  Sport,
  type SportNoun,
  TierSetKind,
} from '@poolmaster/shared/domain';
import { hasWebEntryScreen, type WebEnterableContestType } from '../contest-entry-screens';
import { CONTEST_RULES_FORM_SHAPE } from '../contest-rules-form';
import { SCORING_SETTINGS_FORM_SHAPE } from '../contest-scoring-settings';
import { CONTEST_TYPE_ICONS } from '../contest-type-icons';

/**
 * The ways of picking Create contest can offer: the ones the create contract accepts whose
 * entries have a screen to pick on here.
 */
export type CreatableContestType = Extract<CreateContestRequest['contestType'], WebEnterableContestType>;

/**
 * The ways of picking Create contest offers, one card each, with its own rules fields. A `Record`
 * over the creatable types, so a type that gains an entry screen must gain a card. Each card says
 * what it means in the sport's words.
 */
export const FORMAT_CHOICES: Record<CreatableContestType, { describe: (participant: SportNoun) => string; icon: LucideIcon }> = {
  [ContestType.TIERED]: {
    icon: CONTEST_TYPE_ICONS.TIERED,
    describe: ({ many }) => displayString('page.contests.formatTiered', { participants: many }),
  },
  [ContestType.BUDGET_PICK]: {
    icon: CONTEST_TYPE_ICONS.BUDGET_PICK,
    describe: ({ one }) => displayString('page.contests.formatBudget', { participant: one }),
  },
  [ContestType.RANDOM_DRAW]: {
    icon: CONTEST_TYPE_ICONS.RANDOM_DRAW,
    describe: ({ many }) => displayString('page.contests.formatDraw', { participants: many }),
  },
  [ContestType.PICK_EM]: {
    icon: CONTEST_TYPE_ICONS.PICK_EM,
    describe: () => displayString('page.contests.formatPickEm'),
  },
  [ContestType.BRACKET]: {
    icon: CONTEST_TYPE_ICONS.BRACKET,
    describe: () => displayString('page.contests.formatBracket'),
  },
  [ContestType.SURVIVOR]: {
    icon: CONTEST_TYPE_ICONS.SURVIVOR,
    describe: () => displayString('page.contests.formatSurvivor'),
  },
  [ContestType.CLUTCH_CARD]: {
    icon: CONTEST_TYPE_ICONS.CLUTCH_CARD,
    describe: () => displayString('page.contests.formatClutchCard'),
  },
  [ContestType.SQUARES]: {
    icon: CONTEST_TYPE_ICONS.SQUARES,
    describe: () => displayString('page.contests.formatSquares'),
  },
};

/**
 * The formats a sport's contests may use, in the order the API lists its offered contest types
 * (#2020): those whose entries have a screen to pick on here.
 */
export function formatChoicesFor(contestTypes: readonly ContestType[]) {
  return contestTypes
    .filter(hasWebEntryScreen)
    .map((contestType) => ({ contestType, ...FORMAT_CHOICES[contestType] }));
}

/**
 * The tiers a new contest of `contestType` picks from on `event` (#2054): where the event's opening
 * row for the type says it picks from a player set (`tierSetKind`), the player set the API lists for
 * the slot it starts at, with that set's picks per tier; any other type's are the event's own
 * tier-set slot's. None until the set is listed.
 */
export function pickSetOf(event: SportEventDto, contestType: ContestType, startingSlotId: string | null): { tierCount: number; tieredRosterChoices: SportEventDto['tieredRosterChoices'] } {
  const opening = event.contestOpenings.find((row) => row.contestType === contestType);
  if (opening?.tierSetKind !== TierSetKind.PLAYER) {
    return { tierCount: event.tierCount, tieredRosterChoices: event.tieredRosterChoices };
  }
  const set = event.tierSets.find((each) => each.setKind === TierSetKind.PLAYER && each.seasonSlotId === startingSlotId);
  return { tierCount: set?.tierCount ?? 0, tieredRosterChoices: set?.tieredRosterChoices ?? [] };
}

export const creatableContestTypes = Object.values(ContestType).filter(hasWebEntryScreen) as [
  CreatableContestType,
  ...CreatableContestType[],
];

export function isCreatableContestType(contestType: ContestType): contestType is CreatableContestType {
  return creatableContestTypes.some((creatable) => creatable === contestType);
}

export const createContestFormSchema = z.object({
  ...CONTEST_RULES_FORM_SHAPE,
  ...SCORING_SETTINGS_FORM_SHAPE,
  contestName: formText().min(1, { error: () => displayString('page.contests.createNameRequired') }),
  selectedTemplateId: z.string(),
  contestType: z.enum(creatableContestTypes),
  /** The sport the commissioner chose; null until they choose one, when the first sport on offer stands. */
  sport: z.enum(Sport).nullable(),
  sportEventId: z.string().min(1, { error: () => displayString('page.contests.createChooseEvent') }),
  /** The game a squares contest is played on (#711); empty for every other format. */
  sportEventRoundMatchGameId: z.string(),
  /** The Season slot the chosen offering starts at (#2020), when its setup can start at more than one; empty for the first. */
  startingSlotId: z.string(),
});

export type CreateContestFormValues = z.infer<typeof createContestFormSchema>;

/**
 * A format's starting preset: its default, else the first. The list holds only the event's sport
 * league's templates (#1825: every template is one league's).
 */
export function defaultPresetOf<Preset extends Pick<ContestConfigTemplateDto, 'isDefault'>>(presets: Preset[]) {
  return presets.find((template) => template.isDefault) ?? presets.at(0);
}

/**
 * The format an event's sport league starts on: the format of its first default among the ones the
 * page creates and the event can take (#802: a league has a default for each format, and sorts the
 * one to start on first, such as Formula 1's budget contest, #625). The API lists templates defaults
 * first, by sort order (#3140), so the first listed is it. Null when the league has no default, and
 * the format chosen stays.
 */
export function leagueStartingFormatOf(
  templates: ContestConfigTemplateDto[],
  isAvailable: (format: CreatableContestType) => boolean,
): CreatableContestType | null {
  const formats = templates
    .filter((template) => template.isDefault)
    .map((template) => template.contestType)
    .filter((format): format is CreatableContestType => hasWebEntryScreen(format) && isAvailable(format));
  return formats.at(0) ?? null;
}
