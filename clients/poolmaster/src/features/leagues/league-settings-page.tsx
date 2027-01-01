import { useParams } from 'react-router';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { zUpdateLeagueDetailsRequest } from '@poolmaster/contract/sdk/schemas';
import { pathTo } from '@/features/app-shell/navigation/pages';
import {
  actionOf,
  formatDateDisplay,
  FormPage,
  LeagueIcon,
  leagueIconOptions,
  Page,
  refusalOf,
  rowValueOf,
  SectionBody,
  SectionCard,
  SectionRow,
  SectionRows,
  SectionStack,
  useDisplayPreferences,
  WebAddressBox,
} from '@/features/shared/ui';
import { updateLeagueDetailsMutation, type LeagueDto } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { leagueReads } from './league-cache';
import { buildLeagueWebAddress } from './league-routing';
import { LeagueSettingsSetupStep } from './league-settings-setup-step';
import { leagueContextQueryOptions, useLeagueContext } from './use-league-context';
import { useLeagueSettingsQuery } from './use-league-settings-query';

const saveLeagueWrite = apiWrite(updateLeagueDetailsMutation, {
  // The answer is the league alone, which is neither read's whole answer, so each is read again.
  invalidates: (answer) => leagueReads(answer.league),
  saved: () => ({ title: displayString('page.leagues.editLeagueSaved'), tone: 'success' }),
  refused: { fallback: displayString('page.leagues.editLeagueWeCouldNot') },
  log: { feature: 'league-settings', action: 'league.details.save' },
});

const valuesOf = ({ description, iconKey, name }: LeagueDto) => ({ name, description: description ?? '', iconKey });

/**
 * League settings › General: the league's name, description and icon, saved together in one
 * request, over the two things about it that are shown here and changed elsewhere or never: its
 * web address and its commissioners.
 */
export function LeagueSettingsPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const settingsRead = useLeagueSettingsQuery(useLeagueContext(leagueCode).league?.id ?? '');
  const preferences = useDisplayPreferences();
  return (
    <Page
      header={({ league }) => ({
        title: displayString('page.leagues.settingsLeagueSettings'),
        facts: [
          { kind: 'text', text: displayString('page.leagues.settingsPlanName', { plan: enumLabel('LeaguePlan', league.planEntitlements.plan) }) },
          { kind: 'text', text: displayString('page.leagues.settingsCreated', { date: formatDateDisplay(league.createdAt, preferences, displayString('page.leagues.settingsUnknownDate')) }) },
        ],
      })}
      reads={leagueContextQueryOptions(leagueCode)}
      testId="league-settings-page"
      wayBack={{ back: { label: displayString('page.leagues.contextGuardBackToWelcome'), to: pathTo('welcome') } }}
    >
      {({ changeRefusal, league, seesSetupGuide }) => (
        <>
          {/* The setup guide is a commissioner's own onboarding, as on League Home (#2705). */}
          {seesSetupGuide ? <LeagueSettingsSetupStep leagueId={league.id} /> : null}
          <FormPage
            fields={(field) => [
              field.text('name', { label: displayString('page.leagues.createLeagueLeagueName') }),
              field.longText('description', { label: displayString('page.leagues.createLeagueDescription') }),
              field.icon('iconKey', {
                label: displayString('page.leagues.editLeagueLeagueIcon'),
                options: leagueIconOptions,
                drawIcon: (iconKey) => <LeagueIcon iconKey={iconKey} size="md" />,
                iconTone: 'primary',
              }),
            ]}
            help={displayString('page.leagues.settingsWhatMembersSee')}
            inSection
            key={league.id}
            refusal={refusalOf('LeagueChangeRefusal', changeRefusal)}
            request={(values) => ({ path: { id: league.id }, body: values })}
            savedValues={(answer) => valuesOf(answer.league)}
            schema={zUpdateLeagueDetailsRequest}
            testId="league-settings-general"
            title={displayString('page.leagues.settingsGeneral')}
            values={valuesOf(league)}
            write={saveLeagueWrite}
          />
          <SectionCard testId="league-settings-about" title={displayString('page.leagues.settingsAddressAndCommissioners')}>
            <SectionStack>
              <SectionBody><WebAddressBox isLive testId="league-settings-address" url={buildLeagueWebAddress(league.leagueCode)} /></SectionBody>
              <SectionRows>
                <SectionRow
                  aside={actionOf.goes({ label: displayString('page.leagues.settingsChange'), to: pathTo('manageTeams', { leagueCode }) })}
                  layout="setting"
                  name={displayString('page.leagues.settingsCommissioners')}
                  testId="league-settings-commissioners"
                  {...rowValueOf(settingsRead, ({ commissioners }) => ({ value: commissioners.map((commissioner) => commissioner.name).join(', ') }))}
                />
              </SectionRows>
            </SectionStack>
          </SectionCard>
        </>
      )}
    </Page>
  );
}
