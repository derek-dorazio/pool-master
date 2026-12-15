import { formText } from '@/features/shared/ui/form-text';
import { displayString } from '@poolmaster/contract/display-strings';
import { useState, type SubmitEvent } from 'react';
import { useNavigate } from 'react-router';
import {
  Button,
  ChoiceCard,
  ChoiceCardText,
  FormField,
  Input,
  SectionBody,
  SectionCard,
  SectionNote,
  SectionStack,
} from '@/features/shared/ui';
import { buildInvitePath } from './league-routing';

type FirstRunChoice = 'join' | 'start';

/**
 * Welcome for someone in no league yet (#2705): asks whether they are joining a league or starting
 * one. Join takes the invite code from a join link (a league's own code never lets anyone in, per
 * ux-rules §12 item 3) and opens the join page for it, or points to the emailed join link. Start
 * opens Create league; the new league's Home then shows its setup guide.
 */
export function WelcomeFirstRun({ onStartLeague }: { onStartLeague: () => void }) {
  const navigate = useNavigate();
  const [choice, setChoice] = useState<FirstRunChoice | null>(null);
  const [inviteCode, setInviteCode] = useState('');

  function handleJoin(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = formText().parse(inviteCode);
    if (code) {
      void navigate(buildInvitePath(encodeURIComponent(code)));
    }
  }

  return (
    <SectionCard testId="welcome-first-run" title={displayString('page.welcome.question')}>
      <SectionStack>
        <SectionBody>
          <div aria-label={displayString('page.welcome.question')} className="grid gap-3 sm:grid-cols-2" role="radiogroup">
            <ChoiceCard isSelected={choice === 'join'} onSelect={() => setChoice('join')} testId="welcome-choice-join">
              <ChoiceCardText description={displayString('page.welcome.joinDescription')} label={displayString('page.welcome.joinLabel')} />
            </ChoiceCard>
            <ChoiceCard isSelected={choice === 'start'} onSelect={() => setChoice('start')} testId="welcome-choice-start">
              <ChoiceCardText description={displayString('page.welcome.startDescription')} label={displayString('page.welcome.startLabel')} />
            </ChoiceCard>
          </div>
        </SectionBody>
        {choice === 'join' ? (
          <SectionBody testId="welcome-join">
            <form className="space-y-3" onSubmit={handleJoin}>
              <FormField helperText={displayString('page.welcome.joinCodeHelp')} label={displayString('page.welcome.joinCodeLabel')}>
                <div className="flex flex-wrap gap-3">
                  <Input
                    aria-label={displayString('page.welcome.joinCodeLabel')}
                    autoCapitalize="off"
                    autoComplete="off"
                    className="min-w-0 flex-[1_1_12rem]"
                    data-testid="welcome-join-code"
                    onChange={(event) => setInviteCode(event.target.value)}
                    value={inviteCode}
                  />
                  <Button data-testid="welcome-join-submit" disabled={!formText().parse(inviteCode)} type="submit">
                    {displayString('page.welcome.joinCodeSubmit')}
                  </Button>
                </div>
              </FormField>
              <SectionNote testId="welcome-join-email-hint">{displayString('page.welcome.joinEmailHint')}</SectionNote>
            </form>
          </SectionBody>
        ) : null}
        {choice === 'start' ? (
          <SectionBody testId="welcome-start">
            <SectionNote>{displayString('page.welcome.startBody')}</SectionNote>
            <Button data-testid="welcome-create-league" onClick={onStartLeague} type="button">
              {displayString('page.leagues.createLeagueCreateLeague')}
            </Button>
          </SectionBody>
        ) : null}
      </SectionStack>
    </SectionCard>
  );
}
