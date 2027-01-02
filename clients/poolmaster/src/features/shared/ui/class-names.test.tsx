import { describe, expect, it } from 'vitest';
import { cn } from './class-names';

describe('theme letter spacing in class merges', () => {
  it('lets a later tracking class replace the theme eyebrow spacing, so the later one wins', () => {
    expect(cn('tracking-eyebrow', 'tracking-normal')).toBe('tracking-normal');
  });
});

describe('theme headline size in class merges', () => {
  it('keeps the headline size beside a text colour, and lets a later size replace it', () => {
    expect(cn('text-headline', 'text-foreground')).toBe('text-headline text-foreground');
    expect(cn('text-headline', 'text-sm')).toBe('text-sm');
  });
});

describe('focus ring forms in class merges', () => {
  it('keeps only the last form, so a row drawn on a button\'s look is not given two rings', () => {
    expect(cn('px-3 focus-ring-spaced', 'focus-ring-inset')).toBe('px-3 focus-ring-inset');
    expect(cn('focus-ring-inset', 'focus-ring')).toBe('focus-ring');
  });
});
