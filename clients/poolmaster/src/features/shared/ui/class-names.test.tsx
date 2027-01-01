import { describe, expect, it } from 'vitest';
import { cn } from './class-names';

describe('theme letter spacing in class merges', () => {
  it('lets a later tracking class replace the theme eyebrow spacing, so the later one wins', () => {
    expect(cn('tracking-eyebrow', 'tracking-normal')).toBe('tracking-normal');
  });
});
