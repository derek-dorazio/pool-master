import { displayString } from '@poolmaster/shared/display-strings';
import { LeagueFeatureSwitch, PlanFeature } from '@poolmaster/shared/domain';
import { useQueryClient } from '@tanstack/react-query';
import { updateLeagueFeatureSwitches, type LeagueDto, type UpdateLeagueFeatureSwitchesRequest } from '@/lib/api';
import { extractErrorMessage, throwApiError } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { Notice, SectionBody, SectionCard, SectionRow, SectionRows, Switch } from '@/features/shared/ui';
import { syncLeagueCaches } from './league-cache';

type Part = 'championship' | 'cups';

/** Whether the league's plan has the part at all: the API lists it in `features`, or in `switchedOff` while it is off. */
function planHas(league: LeagueDto, feature: PlanFeature): boolean {
  return league.planEntitlements.features.includes(feature) || league.planEntitlements.switchedOff.includes(feature);
}

/**
 * League settings › Championship and cups (#2667): a switch for the league championship and one
 * for the league's cups and trophy shelf, each with what it is, so the setup guide's step shows
 * commissioners what they get. A flip saves both switches at once; the answer is the league,
 * written into its caches. Off hides the part and nothing behind it is lost. A part the plan leaves
 * out has no switch; the card is left out when the plan has neither.
 */
export function LeagueFeatureSwitchesSection({ league }: { league: LeagueDto }) {
  const queryClient = useQueryClient();
  const mutation = useInvalidatingMutation({
    mutationFn: async (body: UpdateLeagueFeatureSwitchesRequest) => {
      const response = await updateLeagueFeatureSwitches({ path: { id: league.id }, body });
      if (!response.data?.league) {
        throwApiError(response.error, 'Feature switches response is missing data.');
      }
      return response.data.league;
    },
    onSuccess: (updated) => {
      syncLeagueCaches(queryClient, updated);
    },
    // The setup guide's step is done by the first save.
    invalidates: [QueryKeys.leagueSetupGuide.byLeague(league.id)],
  });
  const pending = mutation.isPending ? mutation.variables : undefined;
  const current: UpdateLeagueFeatureSwitchesRequest = pending ?? { championshipSwitch: league.championshipSwitch, cupsSwitch: league.cupsSwitch };
  const parts: Array<{ part: Part; feature: PlanFeature; name: string; pitch: string }> = [
    { part: 'championship', feature: PlanFeature.CHAMPIONSHIP, name: displayString('page.leagues.switchesChampionship'), pitch: displayString('page.leagues.switchesChampionshipPitch', { cup: league.cupName }) },
    { part: 'cups', feature: PlanFeature.CUP_STANDINGS, name: displayString('page.leagues.switchesCups'), pitch: displayString('page.leagues.switchesCupsPitch') },
  ];
  const shown = parts.filter(({ feature }) => planHas(league, feature));
  if (shown.length === 0) {
    return null;
  }
  const isOn = (part: Part) => (part === 'championship' ? current.championshipSwitch : current.cupsSwitch) === LeagueFeatureSwitch.ON;
  const flip = (part: Part, on: boolean) => {
    const value = on ? LeagueFeatureSwitch.ON : LeagueFeatureSwitch.OFF;
    mutation.mutate(part === 'championship' ? { ...current, championshipSwitch: value } : { ...current, cupsSwitch: value });
  };

  return (
    <SectionCard
      help={displayString('page.leagues.switchesHelp')}
      testId="league-settings-switches"
      title={displayString('page.leagues.switchesTitle')}
    >
      {mutation.isError ? (
        <SectionBody>
          <Notice data-testid="league-settings-switches-error" tone="danger">
            {extractErrorMessage(mutation.error, { fallback: displayString('page.leagues.switchesSaveFailed') })}
          </Notice>
        </SectionBody>
      ) : null}
      <SectionRows>
        {shown.map(({ part, name, pitch }) => (
          <SectionRow
            aside={(
              <Switch
                checked={isOn(part)}
                disabled={mutation.isPending || !league.isActive}
                label={name}
                onCheckedChange={(next) => flip(part, next)}
                testId={`league-settings-switch-${part}`}
              />
            )}
            facts={pitch}
            key={part}
            layout="action"
            name={name}
            testId={`league-settings-switch-row-${part}`}
          />
        ))}
      </SectionRows>
    </SectionCard>
  );
}
