import { formText } from '@/features/shared/ui';
import { displayString } from '@poolmaster/contract/display-strings';
import { zCreateContestRequest } from '@poolmaster/contract/sdk/schemas';
import { z } from 'zod';
import type { ContestConfigTemplateDto, SportEventDto, CreateContestRequest } from '@/lib/api';
import { TierSetKind, type ContestType } from '@poolmaster/contract';
import { CONTEST_RULES_FORM_SHAPE } from '../contest-rules/rules-module';
import { SCORING_SETTINGS_FORM_SHAPE } from '../contest-scoring-settings';
import { contestTypeRow } from '../contest-type-table';

/** The contest types Create contest can make: the create request's own. */
export type CreatableContestType = CreateContestRequest['contestType'];

/**
 * The formats a sport's contests may use, one card each, in the order the API lists its offered
 * contest types (#2020): each with its icon and what it means, from the contest type table.
 */
export function formatChoicesFor(contestTypes: readonly ContestType[]) {
  return contestTypes.map((contestType) => {
    const { describe, icon } = contestTypeRow(contestType);
    return { contestType, describe, icon };
  });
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

export const createContestFormSchema = z.object({
  ...CONTEST_RULES_FORM_SHAPE,
  ...SCORING_SETTINGS_FORM_SHAPE,
  contestName: formText().min(1, { error: () => displayString('page.contests.createNameRequired') }),
  selectedTemplateId: z.string(),
  /** The chosen format; null until one is, which the sections after Format, and Create, wait for (#3960). */
  contestType: zCreateContestRequest.shape.contestType.nullable(),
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
