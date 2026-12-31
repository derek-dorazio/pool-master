import type { ComponentProps } from 'react';
import { Select } from '@/features/shared/ui';
import { PREVIEW_EXTEND_MONTHS, previewExtendMonthsLabel } from './preview-extend-months';

/** How far a root admin moves a Premium preview's end: every month the API takes. */
export function PreviewMonthsSelect({ onChange, ...props }: Omit<ComponentProps<typeof Select>, 'children' | 'onChange' | 'value'> & {
  onChange: (months: number) => void;
  value: number;
}) {
  return (
    <Select onChange={(event) => onChange(Number(event.target.value))} {...props}>
      {PREVIEW_EXTEND_MONTHS.map((option) => (
        <option key={option} value={option}>
          {previewExtendMonthsLabel(option)}
        </option>
      ))}
    </Select>
  );
}
