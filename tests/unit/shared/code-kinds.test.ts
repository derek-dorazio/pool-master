import { CODE_RULES, CodeKind, codePatternOf } from '@poolmaster/contract';

describe('each kind of code', () => {
  it.each(Object.values(CodeKind))('%s accepts exactly what its parts describe: its first and later characters, from its shortest to its longest', (kind) => {
    const { first, rest, minLength, maxLength } = CODE_RULES[kind];
    const pattern = codePatternOf(kind);
    const firstOf = (chars: string) => new RegExp(`[${chars}]`);
    const samples = ['A', 'a', '7', '_', '-', ' '];

    for (const start of samples) {
      for (const next of samples) {
        const code = start + next.repeat(Math.max(minLength, 2) - 1);
        expect(pattern.test(code)).toBe(firstOf(first).test(start) && firstOf(rest).test(next));
      }
    }
    expect(pattern.test('A'.repeat(minLength))).toBe(true);
    expect(pattern.test('A'.repeat(maxLength))).toBe(true);
    expect(pattern.test('A'.repeat(maxLength + 1))).toBe(false);
    expect(pattern.test('A'.repeat(minLength - 1))).toBe(false);
  });
});
