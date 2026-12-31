import { displayString } from '@poolmaster/contract/display-strings';
import { FilterPicker } from '@/features/shared/ui';
import { sportLeagueChoiceObject, sportLeagueChoiceSearch, type SportLeaguePickerProps } from './sport-league-choice';

/**
 * Every sport and league on a phone, as one grouped picker in place of the computer's column: a
 * pinned group first ("Your leagues"), then each sport's leagues under its name, after a line for
 * the whole sport where the page can show one. Choosing goes to the choice's link, as a line of
 * the column does.
 */
export function SportLeaguePicker({ choice, className, onPick, pinned, sports, testId, withAllSports = true }: SportLeaguePickerProps) {
  const isShown = (sportUrlSegment: string, leagueUrlSegment: string) =>
    choice.sport?.urlSegment === sportUrlSegment && choice.league?.urlSegment === leagueUrlSegment;
  return (
    <div className={className}>
      <FilterPicker
        label={displayString('page.contestTypes.sportLeaguePickerLabel')}
        onPick={onPick}
        options={[
          ...(withAllSports ? [{ isChosen: choice.sport === null, label: displayString('page.contestTypes.allSports'), to: '?' }] : []),
          ...(pinned === undefined || pinned.leagues.length === 0 ? [] : [{
            label: pinned.title,
            options: pinned.leagues.map((league) => ({
              isChosen: isShown(league.sportUrlSegment, league.urlSegment),
              label: league.name,
              mark: league.mark?.short,
              to: sportLeagueChoiceSearch(league.sportUrlSegment, league.urlSegment),
            })),
          }]),
          ...sports.map((sport) => ({
            label: sport.name,
            options: [
              ...(withAllSports ? [{
                isChosen: choice.sport?.urlSegment === sport.urlSegment && choice.league === null,
                label: displayString('page.contestTypes.allOfSport', { sport: sportLeagueChoiceObject({ sport, league: null }) ?? '' }),
                to: sportLeagueChoiceSearch(sport.urlSegment),
              }] : []),
              ...sport.leagues.map((league) => ({
                isChosen: isShown(sport.urlSegment, league.urlSegment),
                label: league.name,
                mark: league.mark?.short,
                to: sportLeagueChoiceSearch(sport.urlSegment, league.urlSegment),
              })),
            ],
          })),
        ]}
        testId={testId}
      />
    </div>
  );
}
