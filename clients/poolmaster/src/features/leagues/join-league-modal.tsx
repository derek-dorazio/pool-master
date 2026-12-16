import { formText } from '@/features/shared/ui/form-text';
import { displayString } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { FormField, FormModal, Input, SectionNote } from '@/features/shared/ui';
import { buildTypedInvitePath } from './league-routing';

/**
 * Join a league by invite code (#3436), from the league menu: for someone already in a league,
 * who never sees Welcome's join form again. Same field and words as Welcome, and the same way in:
 * the invite's join page, which shows the league and asks to join.
 */
export function JoinLeagueModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const [inviteCode, setInviteCode] = useState('');
  const code = formText().parse(inviteCode);

  function handleClose() {
    setInviteCode('');
    onClose();
  }

  return (
    <FormModal
      canSave={Boolean(code)}
      description={displayString('page.welcome.joinAnotherBody')}
      onCancel={handleClose}
      // Closing by Escape or the close button already runs onCancel (Modal's onClose).
      onOpenChange={() => setInviteCode('')}
      onSave={() => {
        // FormModal saves only while canSave holds, so the code is never empty here.
        setInviteCode('');
        onClose();
        void navigate(buildTypedInvitePath(code));
      }}
      open={isOpen}
      saveLabel={displayString('page.welcome.joinCodeSubmit')}
      saveTestId="join-league-submit"
      size="sm"
      testId="join-league-modal"
      title={displayString('page.welcome.joinTitle')}
    >
      <div className="space-y-3">
        <FormField helperText={displayString('page.welcome.joinCodeHelp')} id="join-league-code" label={displayString('page.welcome.joinCodeLabel')}>
          <Input
            autoCapitalize="off"
            autoComplete="off"
            data-testid="join-league-code"
            id="join-league-code"
            onChange={(event) => setInviteCode(event.target.value)}
            type="text"
            value={inviteCode}
          />
        </FormField>
        <SectionNote testId="join-league-email-hint">{displayString('page.welcome.joinEmailHint')}</SectionNote>
      </div>
    </FormModal>
  );
}
