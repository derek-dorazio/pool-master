import type { LucideIcon } from 'lucide-react';
import { z } from 'zod';
import type { ContestConfigTemplateDto, SportEventDto } from '@/lib/api';
import type { CreateContestRequest } from '@poolmaster/shared/dto';
import {
  ContestType,
  Sport,
  type SportNoun,
  ScoringDefinition,
  TierSetKind,
} from '@poolmaster/shared/domain';
import { hasWebEntryScreen, type WebEnterableContestType } from '../contest-entry-screens';
import { CONTEST_RULES_FORM_SHAPE } from '../contest-rules-form';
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
    describe: ({ many }) => `Pick ${many} from each of the event's tiers, so the favorites are spread across every entry.`,
  },
  [ContestType.BUDGET_PICK]: {
    icon: CONTEST_TYPE_ICONS.BUDGET_PICK,
    describe: ({ one }) => `Every ${one} has a price. Pick a roster whose prices fit under the salary cap.`,
  },
  [ContestType.RANDOM_DRAW]: {
    icon: CONTEST_TYPE_ICONS.RANDOM_DRAW,
    describe: ({ many }) => `A sweepstake: nobody picks. Once entries are in, you run the draw and each entry is dealt ${many} at random.`,
  },
  [ContestType.PICK_EM]: {
    icon: CONTEST_TYPE_ICONS.PICK_EM,
    describe: () => 'Pick the winner of every game, week by week, straight up or ranked by confidence. Add the season\'s other weeks once the contest is created.',
  },
  [ContestType.BRACKET]: {
    icon: CONTEST_TYPE_ICONS.BRACKET,
    describe: () => 'Pick the winner of every game, all the way to the final: the whole bracket before it starts, or a second-chance bracket from a later round.',
  },
  [ContestType.SURVIVOR]: {
    icon: CONTEST_TYPE_ICONS.SURVIVOR,
    describe: () => 'Pick one team to win each week, never the same team twice. A loss puts the entry out; the last ones standing win. Add the season\'s other weeks once the contest is created.',
  },
  [ContestType.CLUTCH_CARD]: {
    icon: CONTEST_TYPE_ICONS.CLUTCH_CARD,
    describe: () => 'Pick one player from each tier. Each player scores from their real box score, and the card with the most points wins.',
  },
  [ContestType.SQUARES]: {
    icon: CONTEST_TYPE_ICONS.SQUARES,
    describe: () => 'A 10x10 grid on one game. Members claim boxes, the numbers are drawn when the grid fills or 5 minutes before kickoff, and the box matching each team\'s last digit wins each quarter and the final score.',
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
  contestName: z.string().trim().min(1, 'Contest name is required.'),
  didNotFinishPoints: z.string(),
  placePoints: z.string(),
  pointsPerWin: z.string(),
  roundMultiplier: z.string(),
  /** The chosen template's scoring definition (its `scoring`); null before a template is chosen. */
  scoringDefinition: z.enum(ScoringDefinition).nullable(),
  selectedTemplateId: z.string(),
  contestType: z.enum(creatableContestTypes),
  sport: z.enum(Sport),
  sportEventId: z.string().min(1, 'Choose an event for the contest.'),
  /** The game a squares contest is played on (#711); empty for every other format. */
  sportEventRoundMatchGameId: z.string(),
  /** The Season slot the chosen offering starts at (#2020), when its setup can start at more than one; empty for the first. */
  startingSlotId: z.string(),
  upsetBonusPerSeed: z.string(),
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
 * The format an event's sport league starts on: the format of its first default by sort order
 * among the ones the page creates and the event can take (#802: a league has a default for each
 * format, and sorts the one to start on first, such as Formula 1's budget contest, #625). Null when
 * the league has no default, and the format chosen stays.
 */
export function leagueStartingFormatOf(
  templates: ContestConfigTemplateDto[],
  isAvailable: (format: CreatableContestType) => boolean,
): CreatableContestType | null {
  const formats = templates
    .filter((template) => template.isDefault)
    .sort((left, right) => left.sortOrder - right.sortOrder)
    .map((template) => template.contestType)
    .filter((format): format is CreatableContestType => hasWebEntryScreen(format) && isAvailable(format));
  return formats.at(0) ?? null;
}
