import { formatDollars } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import { actionOf, refusalOf, SectionCard, SectionRow, SectionRows, type ActionData } from '@/features/shared/ui';
import type { SportEventDto, SportEventOverviewDto } from '@/lib/api';
import { EventDetailsDialog } from './event-details-dialog';
import { EventTiersDialog } from './event-tiers-dialog';
import { buildSportLeaguePath } from './manage-navigation';
import { useSportEventSlotTiersQuery } from './use-sport-event';

const TEST_ID = 'root-admin-event-details';

/**
 * What an event is: its sport league, place, dates, rounds, feed ids, tiers and prices. Edit
 * changes its name, venue and location; its tiers have a dialog of their own until they lock. Its
 * tier and pricing profiles are its sport league's, which the league's row leads to.
 */
export function EventDetailsSection({ event, overview }: { event: SportEventDto; overview: SportEventOverviewDto }) {
  const [isEditing, setIsEditing] = useState(false);
  // Which details the API takes an entry of; only a root admin's read carries them.
  const entries = event.factEntries;
  const notSet = { valueNone: displayString('page.rootAdmin.eventNotSet') };
  return (
    <SectionCard
      testId={TEST_ID}
      title={displayString('page.rootAdmin.eventDetails')}
      trailing={entries === null ? [] : [actionOf.edit({
        opens: () => setIsEditing(true),
        refusal: refusalOf('EventChangeRefusal', event.changeRefusal),
        testId: `${TEST_ID}-edit`,
      })]}
    >
      <SectionRows>
        <SectionRow
          layout="setting"
          name={displayString('page.rootAdmin.eventLeague')}
          testId={`${TEST_ID}-league`}
          value={{ kind: 'name', name: event.sportLeagueName, to: buildSportLeaguePath(event.sportUrlSegment, event.sportLeagueId) }}
        />
        <SectionRow layout="setting" name={displayString('page.rootAdmin.eventVenue')} testId={`${TEST_ID}-venue`} {...(event.venue === null ? notSet : { value: event.venue })} />
        <SectionRow layout="setting" name={displayString('page.rootAdmin.eventLocation')} testId={`${TEST_ID}-location`} {...(event.location === null ? notSet : { value: event.location })} />
        <SectionRow layout="setting" name={displayString('page.rootAdmin.eventStarts')} testId={`${TEST_ID}-starts`} value={{ kind: 'datetime', value: event.startDate }} />
        <SectionRow layout="setting" name={displayString('page.rootAdmin.eventEnds')} testId={`${TEST_ID}-ends`} {...(event.endDate === null ? notSet : { value: { kind: 'datetime' as const, value: event.endDate } })} />
        <SectionRow layout="setting" name={displayString('page.rootAdmin.eventRounds')} testId={`${TEST_ID}-rounds`} value={{ kind: 'text', text: String(event.roundCount) }} />
        {event.providerMappings.map(({ externalId, providerCode, providerName }) => (
          <SectionRow
            key={`${providerCode} ${externalId}`}
            layout="setting"
            name={displayString('page.rootAdmin.eventFeedId', { provider: providerName })}
            testId={`${TEST_ID}-feed-id-${providerCode}`}
            value={{ kind: 'text', text: externalId }}
          />
        ))}
        <TiersRow event={event} />
        <SectionRow
          layout="setting"
          name={displayString('page.rootAdmin.eventTierOrder')}
          testId={`${TEST_ID}-tier-order`}
          {...(overview.tierOrderBasis === null
            ? { valueNone: displayString('page.rootAdmin.eventTierOrderNone') }
            : {
              value: {
                kind: 'text' as const,
                text: enumLabel('FieldOrderBasis', overview.tierOrderBasis),
                detail: overview.tierOrderCoversField ? null : { kind: 'text' as const, text: displayString('page.rootAdmin.eventTierOrderPartial') },
              },
            })}
        />
        <SectionRow
          layout="setting"
          name={displayString('page.rootAdmin.eventSalaryCap')}
          testId={`${TEST_ID}-salary-cap`}
          {...(event.salaryCap === null ? { valueNone: displayString('page.rootAdmin.eventNotPriced') } : { value: formatDollars(event.salaryCap) })}
        />
        {overview.eventPagePath === null ? null : (
          <SectionRow
            aside={actionOf.goes({ label: displayString('page.rootAdmin.eventPublicPageOpen'), to: overview.eventPagePath, testId: `${TEST_ID}-public-page-open` })}
            layout="setting"
            name={displayString('page.rootAdmin.eventPublicPage')}
            testId={`${TEST_ID}-public-page`}
          />
        )}
      </SectionRows>
      {isEditing && entries !== null ? <EventDetailsDialog entries={entries} event={event} onClose={() => setIsEditing(false)} /> : null}
    </SectionCard>
  );
}

/** How many tiers the event has, with their dialog until its release locks them. A later slot's tiers are edited on the Field view. */
function TiersRow({ event }: { event: SportEventDto }) {
  const [isOpen, setIsOpen] = useState(false);
  // The set released with the event (#2044).
  const tierSet = event.tierSets.find(({ isTierSetSlot }) => isTierSetSlot);
  const editable = tierSet === undefined || tierSet.tiersLocked ? null : tierSet;
  const { data: tiers } = useSportEventSlotTiersQuery(event.id, editable?.seasonSlotId ?? '');
  const actions: ActionData[] = tiers === undefined
    ? []
    : [actionOf.opens({ label: displayString('page.rootAdmin.eventTiersEdit'), opens: () => setIsOpen(true), testId: `${TEST_ID}-edit-tiers` })];
  return (
    <>
      <SectionRow
        aside={actions}
        layout="setting"
        name={displayString('page.rootAdmin.eventTiers')}
        testId={`${TEST_ID}-tiers`}
        value={{ kind: 'text', text: String(event.tierCount) }}
      />
      {isOpen && editable !== null && tiers !== undefined ? (
        <EventTiersDialog event={event} onClose={() => setIsOpen(false)} seasonSlotId={editable.seasonSlotId} tiers={tiers} />
      ) : null}
    </>
  );
}
