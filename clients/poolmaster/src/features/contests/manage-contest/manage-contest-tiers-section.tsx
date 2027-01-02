import { formatParticipantCount, sportVocabulary, type SportNoun } from '@poolmaster/contract';
import { displayString, eventNameLabel } from '@poolmaster/contract/display-strings';
import { SectionCard, SectionEmpty, SectionRow, SectionRows } from '@/features/shared/ui';
import type { ContestDetailDto, ContestManagementDetailDto, EffectiveTierDto, SportEventDto } from '@/lib/api';

/** A section of tiers for each event of a contest whose entries pick by tier, as the API says (#2054). */
export function ManageContestTiersSection({ contest, event, managed }: { contest: ContestDetailDto; event: SportEventDto; managed: ContestManagementDetailDto }) {
  if (!managed.picksByTier) return null;
  const isMultiEvent = contest.sportEvents.length > 1;
  return managed.sportEvents.map(({ effectiveTiers, sportEventId }) => {
    const tiersEvent = contest.sportEvents.find((each) => each.sportEventId === sportEventId) ?? event;
    const eventName = eventNameLabel(tiersEvent);
    return (
      <EventTiers
        eventName={eventName}
        key={sportEventId}
        noun={sportVocabulary(event.sport).participant}
        tiers={effectiveTiers}
        title={isMultiEvent ? displayString('page.contests.manageEventTiers', { event: eventName }) : displayString('page.contests.manageTiers')}
      />
    );
  });
}

/** The event's tiers, Tier 1 on top, one per row with how many it holds. */
function EventTiers({ eventName, noun, tiers, title }: { eventName: string; noun: SportNoun; tiers: EffectiveTierDto[]; title: string }) {
  return (
    <SectionCard help={displayString('page.contests.manageTiersHelp', { event: eventName })} testId="contest-tiers" title={title}>
      {tiers.length ? (
        <SectionRows>
          {tiers.map((tier) => (
            <SectionRow
              layout="setting"
              key={tier.tierKey}
              name={displayString('page.contests.manageTierNumber', { n: tier.tierNumber })}
              testId={`contest-tier-${tier.tierNumber}`}
              value={formatParticipantCount(tier.assignments.length, noun)}
            />
          ))}
        </SectionRows>
      ) : (
        <SectionEmpty testId="contest-tiers-empty">{displayString('page.contests.manageNoTiers')}</SectionEmpty>
      )}
    </SectionCard>
  );
}
