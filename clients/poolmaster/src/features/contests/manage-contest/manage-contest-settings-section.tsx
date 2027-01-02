import { formatContestRules, formatContestTypeName, formatEntriesPerTeam, sportVocabulary } from '@poolmaster/contract';
import { displayString, eventNameLabel } from '@poolmaster/contract/display-strings';
import { Lock } from 'lucide-react';
import { useState } from 'react';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { actionOf, HelpTip, Icon, InlinePair, SectionCard, SectionRow, SectionRows, Text, type StatedRefusal } from '@/features/shared/ui';
import type { ContestDetailDto, ContestManagementDetailDto, SportEventDto } from '@/lib/api';
import { ChangeContestEventDialog } from './change-contest-event-dialog';
import { squaresBoxLimitRulesOf } from '../contest-rules/squares';
import { SquaresBoxLimitDialog } from './squares-box-limit-dialog';

/** The contest's settings, one row each, each with the change the API says can be made to it now. */
export function ManageContestSettingsSection({ changeRefusal, contest, event, leagueCode, managed }: {
  changeRefusal: StatedRefusal | null;
  contest: ContestDetailDto;
  event: SportEventDto;
  leagueCode: string;
  managed: ContestManagementDetailDto;
}) {
  const [isChangeEventOpen, setIsChangeEventOpen] = useState(false);
  const [isBoxLimitOpen, setIsBoxLimitOpen] = useState(false);
  const { canEditRules, configuration } = managed;
  // A squares contest's rules as its box limit row and dialog read them; null for any other contest.
  const boxLimitRules = squaresBoxLimitRulesOf(configuration);
  const isMultiEvent = contest.sportEvents.length > 1;
  const eventName = eventNameLabel(event);
  const rules = formatContestRules(configuration, managed, sportVocabulary(event.sport).participant, managed.salaryCap, managed.games);
  return (
    <SectionCard
      help={displayString(canEditRules ? 'page.contests.manageSettingsHelpOpen' : 'page.contests.manageSettingsHelpLocked')}
      testId="manage-contest-settings"
      title={displayString('page.contests.manageContest')}
      trailing={canEditRules ? [
        actionOf.edit({ apiAction: 'edit-rules', refusal: changeRefusal, testId: 'manage-contest-edit', to: pathTo('editContest', { leagueCode, contestId: contest.id }) }),
      ] : <WithLock testId="manage-contest-locked" words={displayString('page.contests.manageLocked')} />}
    >
      <SectionRows>
        <SectionRow layout="setting" name={displayString('page.contests.manageName')} testId="manage-contest-name" value={contest.name} />
        <SectionRow
          layout="setting"
          // In Set up a contest can move to another start of its contest type in its Season (#2014,
          // #2634), as the API says; a squares contest's event came with its game, so it stays.
          aside={managed.canChangeCoverage ? [
            actionOf.opens({ apiAction: 'change-event', label: displayString('page.contests.manageChange'), opens: () => setIsChangeEventOpen(true), refusal: changeRefusal, testId: 'manage-contest-change-event' }),
          ] : canEditRules ? <FixedNote /> : undefined}
          name={displayString(isMultiEvent ? 'page.contests.manageEvents' : 'page.contests.manageEvent')}
          testId="manage-contest-event-row"
          value={{
            kind: 'text',
            text: isMultiEvent
              ? displayString('page.contests.manageEventCount', { n: contest.sportEvents.length })
              : event.venue ? `${eventName} · ${event.venue}` : eventName,
            detail: { kind: 'labelledDate', label: displayString(isMultiEvent ? 'page.contests.manageFirstEventStarts' : 'page.contests.manageStarts'), value: event.startDate },
          }}
        />
        <SectionRow layout="setting" aside={canEditRules ? <FixedNote /> : undefined} name={displayString('page.contests.manageFormat')} testId="manage-contest-format" value={formatContestTypeName(contest.contestType)} />
        <SectionRow layout="setting" name={displayString('page.contests.manageRules')} testId="manage-contest-rules" value={rules} />
        {boxLimitRules !== null ? (
          <SectionRow
            layout="setting"
            // An open squares contest's box limit changes until the draw (#711), as the API says.
            aside={managed.canChangeBoxLimit ? [
              actionOf.opens({ apiAction: 'change-box-limit', label: displayString('page.contests.manageChange'), opens: () => setIsBoxLimitOpen(true), refusal: changeRefusal, testId: 'manage-contest-change-box-limit' }),
            ] : undefined}
            name={displayString('page.contests.manageBoxesPerTeam')}
            testId="manage-contest-box-limit"
            value={boxLimitRules.maxSquaresPerEntry}
          />
        ) : null}
        <SectionRow layout="setting" name={displayString('page.contests.manageEntriesPerMember')} testId="manage-contest-entries-per-team" value={formatEntriesPerTeam(configuration.maxEntriesPerSquad)} />
      </SectionRows>
      <ChangeContestEventDialog contestId={contest.id} eventName={eventName} leagueId={contest.leagueId} onClose={() => setIsChangeEventOpen(false)} open={isChangeEventOpen} refusal={changeRefusal} />
      {boxLimitRules !== null ? (
        <SquaresBoxLimitDialog contest={managed} onClose={() => setIsBoxLimitOpen(false)} open={isBoxLimitOpen} refusal={changeRefusal} rules={boxLimitRules} />
      ) : null}
    </SectionCard>
  );
}

/** Beside a setting that stays as the contest was created with it, while others can still change. */
function FixedNote() {
  return (
    <InlinePair>
      <WithLock words={displayString('page.contests.manageFixed')} />
      <HelpTip label={displayString('page.contests.manageWhyFixed')} testId="manage-contest-fixed-help">{displayString('page.contests.manageSetAtCreation')}</HelpTip>
    </InlinePair>
  );
}

function WithLock({ testId, words }: { testId?: string; words: string }) {
  return <Text data-testid={testId} variant="caption"><InlinePair><Icon icon={Lock} size={13} />{words}</InlinePair></Text>;
}
