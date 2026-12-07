import { describe, expect, it } from 'vitest';
import { PREVIEW_EXTEND_MONTHS, previewExtendMonthsLabel } from './preview-extend-months';

describe('preview extension months', () => {
  it('offers every month the API takes, 1 to 24, read from its request schema rather than a list of its own', () => {
    expect(PREVIEW_EXTEND_MONTHS).toEqual(Array.from({ length: 24 }, (_, index) => index + 1));
  });

  it('labels a choice in months from today', () => {
    expect(previewExtendMonthsLabel(1)).toBe('1 month from today');
    expect(previewExtendMonthsLabel(6)).toBe('6 months from today');
  });
});
