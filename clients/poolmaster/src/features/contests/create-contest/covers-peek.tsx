import { formatParticipantCount, type SportNoun } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { useQueryClient } from '@tanstack/react-query';
import type { ContestOfferingDto } from '@/lib/api';
import { DetailsPeek, PeekCard, QueryState, Text } from '@/features/shared/ui';
import { offeringParticipantsQueryOptions, useContestOfferingParticipantsQuery, type OfferingAsked } from '../use-contest-offering-participants-query';

/**
 * How many a contest of an offering covers (#3453), as the API counts them ("32 teams"), opening a
 * peek of who they are. The names are read when the peek first opens (a mouse starts the read as it
 * arrives), and not before. Nothing until the API can count them. A button of its own: it sits
 * beside a card, never inside one.
 */
export function CoversPeek({ leagueId, offering, participant }: {
  leagueId: string;
  offering: OfferingAsked & Pick<ContestOfferingDto, 'label' | 'participantCount' | 'startingSlotId'>;
  /** The sport's word for one of them and for many. */
  participant: SportNoun;
}) {
  const queryClient = useQueryClient();
  if (offering.participantCount === null) {
    return null;
  }
  const count = formatParticipantCount(offering.participantCount, participant);
  const testId = `contest-covers-count-${offering.startingSlotId}`;
  return (
    <Text variant="caption">
      <DetailsPeek
        icon={count}
        label={displayString('page.contests.createCoversPeek', { count, covers: offering.label })}
        onHoverStart={() => {
          // A failed read shows in the card when it opens; starting it early needs no handler.
          queryClient.query(offeringParticipantsQueryOptions(leagueId, offering)).catch(() => undefined);
        }}
        testId={testId}
        trigger="text"
      >
        <CoveredNames count={count} leagueId={leagueId} offering={offering} testId={testId} />
      </DetailsPeek>
    </Text>
  );
}

function CoveredNames({ count, leagueId, offering, testId }: { count: string; leagueId: string; offering: OfferingAsked & Pick<ContestOfferingDto, 'label'>; testId: string }) {
  const namesQuery = useContestOfferingParticipantsQuery(leagueId, offering);
  return (
    <QueryState error={displayString('page.contests.createCoversNamesFailed')} loading={displayString('page.contests.createCoversNamesLoading')} query={namesQuery} testId={testId}>
      {(participants) => (
        <PeekCard
          facts={[]}
          // A golf field runs past 150 names, so the list scrolls inside the card.
          subtitle={<span className="block max-h-60 overflow-y-auto">{participants.map(({ name }) => name).join(', ')}</span>}
          testId={`${testId}-card`}
          title={displayString('page.contests.createCoversPeek', { count, covers: offering.label })}
        />
      )}
    </QueryState>
  );
}
