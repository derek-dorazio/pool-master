import { ContestOpening, type ContestType } from '@poolmaster/contract';
import type { ContestConfigTemplateDto, SportEventListItemDto } from '@/lib/api';

/** The API's word on whether a contest of this contest type can start on the event now (#1929). */
function eventOpening(event: SportEventListItemDto, contestType: ContestType) {
  return event.contestOpenings.find((row) => row.contestType === contestType) ?? null;
}

/**
 * The events a contest of this format can be created on: those the API says it opens on now. For
 * squares that includes a knockout under way (#711), and an event offers only
 * its own definition's formats (#936).
 */
function contestEventsFor(events: readonly SportEventListItemDto[], contestType: ContestType) {
  return events.filter((event) => eventOpening(event, contestType)?.opening === ContestOpening.OPEN);
}

/**
 * Whether the template is offered on the event (#2010): the event has a Season slot of a slot
 * definition the template lists, both as the API gives them.
 */
function coversEvent(template: Pick<ContestConfigTemplateDto, 'slots'>, event: SportEventListItemDto): boolean {
  return template.slots.some((slot) => event.slotDefinitionIds.includes(slot.id));
}

/** The events a contest can be created on from this template (#803), soonest first as given. */
export function contestEventsForTemplate(
  events: readonly SportEventListItemDto[],
  template: Pick<ContestConfigTemplateDto, 'slots' | 'contestType'>,
) {
  return contestEventsFor(events, template.contestType)
    .filter((event) => coversEvent(template, event));
}
