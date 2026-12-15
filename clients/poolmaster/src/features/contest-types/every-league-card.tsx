import { displayString } from '@poolmaster/contract/display-strings';
import { ChoiceChips, Heading, SectionBody, SectionCard } from '@/features/shared/ui';
import { sportLeagueChoiceSearch, type FilterableSport } from './sport-league-choice';

/**
 * Every sport's leagues as chips, on a phone below what they narrow (#1701): the full list of
 * what can be run, each chip a link that picks that league. `onPick`
 * runs as one is followed, to scroll back up to what it narrows.
 */
export function EveryLeagueCard({ className, onPick, sports, testId }: {
  className?: string;
  onPick?: () => void;
  sports: readonly FilterableSport[];
  testId: string;
}) {
  return (
    <div className={className}>
      <SectionCard testId={testId} title={displayString('page.contestTypes.everyLeagueEveryLeagueYou')}>
        <SectionBody>
          <div className="space-y-4">
            {sports.map(({ sport, urlSegment, name, leagues }) => (
              <div className="space-y-2" key={sport}>
                <Heading level={3} variant="eyebrow">{name}</Heading>
                <ChoiceChips
                  aria-label={displayString('page.contestTypes.everyLeagueSportLeagues', { sport: name })}
                  items={leagues.map((league) => ({
                    isChosen: false,
                    label: league.name,
                    onClick: onPick,
                    testId: `${testId}-${urlSegment}-${league.urlSegment}`,
                    to: sportLeagueChoiceSearch(urlSegment, league.urlSegment),
                  }))}
                  layout="wrap"
                />
              </div>
            ))}
          </div>
        </SectionBody>
      </SectionCard>
    </div>
  );
}
