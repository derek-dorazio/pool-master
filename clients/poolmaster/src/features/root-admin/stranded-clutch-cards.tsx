import { errorDetailsOf } from '@poolmaster/contract/error-details';
import { Text } from '@/features/shared/ui';
import type { ClutchCardsRunningDetails } from '@/lib/api';
import { errorAnswerOf } from '@/lib/errors';

/**
 * The Clutch Cards a change would strand (#3536, #3557), as list items: each by name, with its
 * sport league where `showSportLeague` (a provider reaches several), and how many more there are
 * past the ones the API names.
 */
export function StrandedClutchCardItems({ showSportLeague = false, stranded }: { showSportLeague?: boolean; stranded: ClutchCardsRunningDetails }) {
  const more = stranded.strandedClutchCardTotal - stranded.strandedClutchCards.length;
  return (
    <>
      {stranded.strandedClutchCards.map((contest) => (
        <li key={contest.contestId}>{showSportLeague ? `${contest.name} (${contest.sportLeagueName})` : contest.name}</li>
      ))}
      {more > 0 ? <li key="more">{`and ${String(more)} more`}</li> : null}
    </>
  );
}

/** The Clutch Cards a refusal names in its details, from whichever of the three refusals carries them. */
function strandedOf(error: unknown): ClutchCardsRunningDetails | undefined {
  const refusal = errorAnswerOf(error);
  return errorDetailsOf('SPORT_LEAGUE_CLUTCH_CARD_RUNNING', refusal)
    ?? errorDetailsOf('PROVIDER_CLUTCH_CARD_RUNNING', refusal)
    ?? errorDetailsOf('PROVIDER_SWITCH_NOT_READY', refusal);
}

/**
 * Under a refused save: the Clutch Cards still running that the change would strand, read from the
 * refusal's details (#3557). Nothing for a refusal that names none.
 */
export function StrandedClutchCardsRefusal({ error, showSportLeague = false, testId }: { error: unknown; showSportLeague?: boolean; testId: string }) {
  const stranded = strandedOf(error);
  if (stranded === undefined || stranded.strandedClutchCardTotal === 0) return null;
  return (
    <div data-testid={testId}>
      <Text as="p" size="sm">Clutch Cards still running:</Text>
      <Text as="div" size="sm">
        <ul className="list-disc pl-5">
          <StrandedClutchCardItems showSportLeague={showSportLeague} stranded={stranded} />
        </ul>
      </Text>
    </div>
  );
}
