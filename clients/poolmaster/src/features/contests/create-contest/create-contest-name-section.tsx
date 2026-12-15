import { displayString } from '@poolmaster/contract/display-strings';
import { FormField, FormSection, Input } from '@/features/shared/ui';

/**
 * Create contest, step 4: the contest's name, suggested from the event and format until the
 * commissioner types their own.
 */
export function CreateContestNameSection({ onChange, value }: { onChange: (name: string) => void; value: string }) {
  return (
    <FormSection help={displayString('page.contests.createNameHelp')} step={4} testId="create-contest-name" title={displayString('page.contests.createNameTitle')}>
      <FormField label={displayString('page.contests.createNameLabel')}>
        <Input data-testid="contest-name" onChange={(event) => onChange(event.target.value)} type="text" value={value} />
      </FormField>
    </FormSection>
  );
}
