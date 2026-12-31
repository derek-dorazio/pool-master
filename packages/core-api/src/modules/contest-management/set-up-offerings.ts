/**
 * What Create contest's Set up shows of each offering on its event (#4378), from the offerings as
 * read and the sets they pick from: which is its contest type's default, whether it needs a game
 * chosen, the tiers it picks from, and whether its picks can be previewed. Pure: the offerings
 * reader (`ContestOfferingsReader.ofEvent`) makes the one read of the sets.
 */
import {
  ContestOpening,
  contestSetChoice,
  needsGameChosen,
  pickPreviewRefusal,
  picksByTier,
  previewsFromTeamSet,
  tieredRosterChoices,
  type ContestConfigTemplate,
} from '@poolmaster/shared/domain';
import { OWN_TEAM_SET, type ContestSetAsk } from '../events/event-set-slot-reader';
import type { CurrentSeasonSlot } from '../events/season-slot-events-reader';
import type { ContestSet } from '../events/sport-event-tier-service';
import type { ContestOffering, CountedOffering, SetUpOffering } from './offerings';
import type { ContestCreateSportEventState } from './service';

/** A set Set up asks for: the one an offering that picks by tier picks from, or for a null offering the event's own team set, which a preview picks from. */
interface SetUpSetAsk extends ContestSetAsk {
  offering: Pick<ContestOffering, 'templateId' | 'startingSlotId'> | null;
}

/** The answer to an ask of Set up's (`SportEventTierService.contestSets`). */
export type SetUpSet = ContestSet & { ask: SetUpSetAsk };

/** What stands for a set nobody asked for, since no offering reads it. */
const NO_SET: ContestSet = { tierSizes: [], isPriced: false };

/**
 * The sets to ask for, for one event's offerings: each offering's that picks by tier, by the slots
 * it covers, and the event's own team set when a preview would pick from it. None when no offering
 * reads a set.
 */
export function setUpSetAsks(sportEventId: string, offerings: readonly ContestOffering[], seasonSlots: readonly CurrentSeasonSlot[]): SetUpSetAsk[] {
  const definitionOf = new Map(seasonSlots.map(({ slot }) => [slot.id, slot.slotDefinitionId]));
  const covered = offerings.flatMap((offering) => {
    const choice = picksByTier(offering.contestType)
      ? contestSetChoice(offering.contestType, offering.seasonSlotIds.flatMap((id) => definitionOf.get(id) ?? []))
      : null;
    return choice === null ? [] : [{ sportEventId, ...choice, offering }];
  });
  const previewed = offerings.some((offering) => previewsFromTeamSet(offering.contestType));
  return previewed ? [...covered, { sportEventId, ...OWN_TEAM_SET, offering: null }] : covered;
}

/** The event's offerings with what Set up shows of each. `templates` are in their own order, and the offerings soonest first. */
export function setUpOfferingsOf(
  event: Pick<ContestCreateSportEventState, 'status' | 'participantCount'>,
  offerings: readonly CountedOffering[],
  templates: readonly Pick<ContestConfigTemplate, 'id' | 'isDefault'>[],
  sets: readonly SetUpSet[],
): SetUpOffering[] {
  const ownTeamSet = sets.find(({ ask }) => ask.offering === null) ?? NO_SET;
  const defaults = defaultOfferingsOf(offerings, templates);
  return offerings.map((offering) => {
    const { tierSizes } = sets.find(({ ask }) => ask.offering?.templateId === offering.templateId && ask.offering.startingSlotId === offering.startingSlotId) ?? NO_SET;
    return {
      ...offering,
      isDefault: defaults.has(offering),
      needsGame: needsGameChosen(offering.contestType),
      previewRefusal: pickPreviewRefusal(offering.contestType, { status: event.status, participantCount: event.participantCount, ownTeamSet }),
      tierSet: picksByTier(offering.contestType) ? { tierCount: tierSizes.length, tieredRosterChoices: tieredRosterChoices(tierSizes) } : null,
    };
  });
}

/**
 * The offering Set up starts each contest type from: of those that can open now, its default
 * template's, else its first template's in the templates' order, at that template's soonest start.
 * A contest type with none that can open has no default.
 */
function defaultOfferingsOf(offerings: readonly CountedOffering[], templates: readonly Pick<ContestConfigTemplate, 'id' | 'isDefault'>[]): ReadonlySet<CountedOffering> {
  const open = offerings.filter((offering) => offering.opening === ContestOpening.OPEN);
  const inTurn = [...templates.filter((template) => template.isDefault), ...templates.filter((template) => !template.isDefault)];
  const defaults = new Map<string, CountedOffering>();
  for (const template of inTurn) {
    const soonest = open.find((offering) => offering.templateId === template.id);
    if (soonest !== undefined && !defaults.has(soonest.contestType)) defaults.set(soonest.contestType, soonest);
  }
  return new Set(defaults.values());
}
