import { displayString } from '@poolmaster/contract/display-strings';
import { ChoiceChips } from '@/features/shared/ui';
import { sportLeagueChoiceLabel, sportLeagueChoiceSearch, type SportLeaguePickerProps } from './sport-league-choice';

/**
 * The sport switch on a phone (#1701): every sport on one scrolling row of chips. A chosen league
 * (picked in the "Every league you can run" card) stands in its sport's place as one chip, "NHL",
 * whose × goes back to the sport, unless the page shows leagues its own way (`withLeagueChip`
 * false). A pinned group's leagues come first, each a chip opening its league; the chosen league's
 * pinned chip is the chosen chip then, so the row opens at the group rather than past it.
 */
export function SportChipRow({ choice, className, onPick, pinned, sports, testId, withAllSports = true, withLeagueChip = true }: SportLeaguePickerProps & { withLeagueChip?: boolean }) {
  const label = withLeagueChip ? sportLeagueChoiceLabel(choice) : null;
  const isPinnedChosen = (league: { sportUrlSegment: string; urlSegment: string }) => choice.sport?.urlSegment === league.sportUrlSegment && choice.league?.urlSegment === league.urlSegment;
  const pinnedChosen = (pinned?.leagues ?? []).some(isPinnedChosen);
  return (
    <div className={className}>
      <ChoiceChips
        aria-label={displayString('page.contestTypes.sportChipSport')}
        clearable={choice.sport && label ? { label, replaces: sportLeagueChoiceSearch(choice.sport.urlSegment), testId: `${testId}-clear` } : undefined}
        items={[
          ...(withAllSports ? [{ isChosen: choice.sport === null, label: displayString('page.contestTypes.allSports'), onClick: onPick, testId: `${testId}-all`, to: '?' }] : []),
          ...(pinned?.leagues ?? []).map((league) => ({
            isChosen: isPinnedChosen(league),
            label: league.name,
            mark: league.mark,
            onClick: onPick,
            testId: `${testId}-pinned-${league.sportUrlSegment}-${league.urlSegment}`,
            to: sportLeagueChoiceSearch(league.sportUrlSegment, league.urlSegment),
          })),
          ...sports.map(({ sport, urlSegment, name, mark }) => ({
            isChosen: !pinnedChosen && choice.sport?.sport === sport,
            label: name,
            mark,
            onClick: onPick,
            testId: `${testId}-${urlSegment}`,
            to: sportLeagueChoiceSearch(urlSegment),
          })),
        ]}
        testId={testId}
      />
    </div>
  );
}
