import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import resolveConfig from 'tailwindcss/resolveConfig';
import { describe, expect, it } from 'vitest';
import tailwindConfig from '../../tailwind.config';
import themeCss from './globals.css?raw';

const definedTokens = new Set([...themeCss.matchAll(/(--[\w-]+):/g)].map(([, name]) => name));
/** Without Tailwind's own (`--tw-…`), which it defines on every element. */
const referencedTokens = new Set([...themeCss.matchAll(/var\((--(?!tw-)[\w-]+)/g)].map(([, name]) => name));

/** The tokens a block sets, by name, with each one's value. */
function tokensIn(block: string): Map<string, string> {
  return new Map([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));
}

const DARK_SELECTOR = ':root[data-color-scheme="dark"] {';
const darkBlock = themeCss.slice(themeCss.indexOf(DARK_SELECTOR) + DARK_SELECTOR.length).split('}')[0] ?? '';
const darkTokens = tokensIn(darkBlock);
const lightTokens = tokensIn(themeCss.slice(0, themeCss.indexOf(DARK_SELECTOR)));

/** Tokens that are not colours: type, spacing, motion. */
const NOT_A_COLOUR = /^--(font|tracking|radius|ease|duration)/;

/**
 * Colour roles that are deliberately the same in both modes: the navy header bar and the text on
 * it, the dark text on gold, the silver and bronze medals, the deep shadows, and the orange and the
 * tennis ball in the drawings, which read on paper and graphite alike.
 */
const SAME_IN_BOTH_MODES = new Set([
  '--surface-inverse',
  '--surface-inverse-deep',
  '--text-on-inverse',
  '--text-on-inverse-muted',
  '--surface-on-inverse-subtle',
  '--surface-on-inverse-hover',
  '--border-on-inverse',
  '--border-on-inverse-strong',
  '--status-final-surface',
  '--status-final-text',
  '--text-label-on-inverse',
  '--nav-row-tools',
  '--nav-row-manage',
  '--primary-foreground',
  '--accent-foreground',
  '--trophy-silver',
  '--trophy-bronze',
  '--shadow-xl',
  '--shadow-2xl',
  '--illustration-orange',
  '--illustration-tennis-ball',
]);

/** Whether a light value follows, through `var(--…)`, a token that dark mode redefines. */
function followsADarkValue(name: string, seen = new Set<string>()): boolean {
  if (darkTokens.has(name)) return true;
  if (seen.has(name)) return false;
  seen.add(name);
  const value = lightTokens.get(name) ?? '';
  return [...value.matchAll(/var\((--[\w-]+)\)/g)].some(([, reference]) => followsADarkValue(reference, seen));
}

/** WCAG contrast ratio between two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const channel = (hex: string, at: number) => {
    const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.039_28 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (hex: string) => 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** A colour at a strength over another, as the browser blends it. */
function over(base: string, colour: string, strength: number): string {
  const channel = (hex: string, at: number) => Number.parseInt(hex.slice(at, at + 2), 16);
  return `#${[1, 3, 5]
    .map((at) => Math.round(channel(base, at) * (1 - strength) + channel(colour, at) * strength).toString(16).padStart(2, '0'))
    .join('')}`;
}

/** A value's colour over a ground in one mode, followed through every `var(--…)` and part-strength mix to its #rrggbb. */
function colourOf(value: string, mode: 'light' | 'dark', ground: string): string {
  const reference = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
  if (reference) {
    return colourOf((mode === 'dark' ? darkTokens.get(reference) : undefined) ?? lightTokens.get(reference) ?? '', mode, ground);
  }
  const mix = /^color-mix\(in srgb, (.+) (\d+)%, (transparent|var\(--[\w-]+\))\)$/.exec(value);
  return mix ? over(mix[3] === 'transparent' ? ground : colourOf(mix[3], mode, ground), colourOf(mix[1], mode, ground), Number(mix[2]) / 100) : value;
}

/** The rules Tailwind writes for some classes under the app's own theme. */
async function cssFor(classes: string): Promise<string> {
  const plugin = tailwindcss({ ...tailwindConfig, content: [{ raw: classes }], plugins: [] });
  return (await postcss([plugin]).process('@tailwind utilities;', { from: undefined })).css;
}

describe('theme file', () => {
  it('defines every token it references, so no setting silently falls back to the inherited colour', () => {
    const undefinedTokens = [...referencedTokens].filter((name) => !definedTokens.has(name));

    expect(undefinedTokens).toEqual([]);
  });

  it('turns dark mode on from the data-color-scheme the app sets on the root, with no .dark class or media query of its own', () => {
    expect(themeCss.indexOf(DARK_SELECTOR)).toBeGreaterThan(-1);
    expect(darkTokens.size).toBeGreaterThan(0);
    expect(darkBlock).toMatch(/color-scheme: dark;/);
    expect(themeCss).not.toMatch(/^\s*\.dark\s*\{/m);
    expect(themeCss).not.toMatch(/prefers-color-scheme/);
  });

  it('gives every colour role a dark value, or one it follows, unless it is listed as the same in both modes', () => {
    const roles = [...lightTokens.keys()].filter((name) => !name.startsWith('--color-') && !NOT_A_COLOUR.test(name));
    const missing = roles.filter((name) => !SAME_IN_BOTH_MODES.has(name) && !followsADarkValue(name));

    expect(missing).toEqual([]);
  });

  it('lists as the same in both modes only roles that really have no dark value', () => {
    const listedButChanged = [...SAME_IN_BOTH_MODES].filter((name) => !lightTokens.has(name) || followsADarkValue(name));

    expect(listedButChanged).toEqual([]);
  });

  it('sets dark mode only on roles, never by changing a raw brand colour', () => {
    expect([...darkTokens.keys()].filter((name) => name.startsWith('--color-'))).toEqual([]);
  });

  it('puts dark mode on graphite pages and cards with the navy kept for the header bar', () => {
    expect(darkTokens.get('--surface-canvas')).toBe('var(--color-graphite-900)');
    expect(darkTokens.get('--surface-raised')).toBe('var(--color-graphite-800)');
    expect(lightTokens.get('--color-graphite-900')).toBe('#121316');
    expect(lightTokens.get('--color-graphite-800')).toBe('#1a1c20');
    expect(darkTokens.has('--surface-inverse')).toBe(false);
    expect(lightTokens.get('--surface-inverse')).toBe('var(--color-navy-600)');
  });

  it('uses today’s gold in light mode and the muted gold in dark mode', () => {
    expect(lightTokens.get('--accent-primary')).toBe('var(--color-gold-400)');
    expect(lightTokens.get('--color-gold-400')).toBe('#f5b800');
    expect(darkTokens.get('--accent-primary')).toBe('var(--color-gold-muted)');
    expect(lightTokens.get('--color-gold-muted')).toBe('#dcb455');
  });

  it('uses the dusty red in each mode, with dark text on a red button in dark mode', () => {
    expect(lightTokens.get('--color-red-400')).toBe('#b05157');
    expect(lightTokens.get('--color-red-300')).toBe('#c46a70');
    expect(lightTokens.get('--text-danger')).toBe('var(--color-red-400)');
    expect(darkTokens.get('--text-danger')).toBe('var(--color-red-300)');
    expect(darkTokens.get('--text-on-danger')).toBe('var(--color-graphite-900)');
  });

  it('draws the How to Play grass in the dusty greens in both modes', () => {
    expect(lightTokens.get('--illustration-grass')).toBe('#7d9c72');
    expect(lightTokens.get('--illustration-grass-dark')).toBe('#6c8a62');
    expect(darkTokens.get('--illustration-grass')).toBe('#55705a');
    expect(darkTokens.get('--illustration-grass-dark')).toBe('#4a634f');
  });

  it('draws the hockey puck with a dark value of its own, so it shows on graphite ice', () => {
    expect(darkTokens.get('--illustration-puck')).toBe('#0a0b0d');
    expect(darkTokens.get('--illustration-puck-top')).toBe('#5a5e66');
  });

  it('gives small labels the navy haze in dark mode, since label blue on graphite is too dark to read', () => {
    expect(darkTokens.get('--text-label')).toBe('var(--color-navy-200)');
  });

  it('lifts the selected tab blue in dark mode so white text clears 4.5:1 and the tab clears 3:1 against a card', () => {
    const selected = lightTokens.get('--color-field-blue-lifted') ?? '';
    const card = lightTokens.get('--color-graphite-800') ?? '';

    expect(darkTokens.get('--surface-selected')).toBe('var(--color-field-blue-lifted)');
    expect(contrast(selected, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(selected, card)).toBeGreaterThanOrEqual(3);
  });

  describe('words on a page or a card', () => {
    /** The surfaces that carry words of their own colour: navy, and the selected tab's blue. */
    const HAS_ITS_OWN_WORDS = /inverse|selected/;
    const GROUNDS = ['--surface-canvas', '--surface-raised'];
    const surfaces = [...lightTokens.keys()].filter((name) =>
      /^--(surface-|workflow-.*surface$|status-.*-surface$|table-.*-surface$)/.test(name)
      && !HAS_ITS_OWN_WORDS.test(name) && !(lightTokens.get(name) ?? '').includes('inverse'));

    it.each(['light', 'dark'] as const)('the accent and the text colour clear 4.5:1 on every surface in %s mode, its tints over the page and over a card', (mode) => {
      const tooFaint = ['--text-accent', '--text-primary'].flatMap((words) => surfaces.flatMap((surface) => GROUNDS
        .filter((ground) => {
          const fill = colourOf(`var(${surface})`, mode, colourOf(`var(${ground})`, mode, ''));
          return !(contrast(colourOf(`var(${words})`, mode, fill), fill) >= 4.5);
        })
        .map((ground) => `${words} on ${surface} over ${ground}`)));

      expect(surfaces).toEqual(expect.arrayContaining([...GROUNDS, '--surface-quiet-strong', '--surface-row-alt', '--table-row-hover-surface']));
      expect(tooFaint).toEqual([]);
    });

    it.each([
      // The yellow of a drawn mark is exempt: an icon or a step's numeral has the same said in words
      // beside it, and a standings count is yellow by the owner's choice, with its button saying it aloud.
      ['light', ['--mark-accent']],
      ['dark', []],
    ] as const)('in %s mode the only words or marks too pale for a card are %j', (mode, exempt) => {
      const card = colourOf('var(--surface-raised)', mode, '');
      const roles = ['--mark-accent', ...[...lightTokens.keys()].filter((name) => name.startsWith('--text-') && !name.includes('-on-'))];

      expect(roles).toContain('--text-accent');
      expect(roles.filter((name) => !(contrast(colourOf(`var(${name})`, mode, card), card) >= 4.5))).toEqual(exempt);
    });

    it('draws a yellow mark in the mark colour, so a numeral or an icon does not fall back to the text colour', () => {
      expect(themeCss).toMatch(/\.accent-mark \{\s*color: var\(--mark-accent\);\s*\}/);
    });

    it('has no gold fill among the text colours, so a word drawn in it is not a class that exists', async () => {
      const { textColor } = resolveConfig(tailwindConfig).theme;

      expect(textColor['primary']).not.toHaveProperty('DEFAULT');
      expect(textColor['accent']).toHaveProperty('DEFAULT', 'var(--text-accent)');
      expect(await cssFor('text-primary hover:text-primary/50')).toBe('');
      expect(await cssFor('text-mark-accent')).toBe('');
      expect(await cssFor('text-primary-foreground')).toContain('var(--primary-foreground)');
      for (const fill of ['bg-primary', 'bg-primary/10', 'border-primary', 'accent-primary', 'fill-primary', 'bg-accent/30']) {
        expect(await cssFor(fill)).toMatch(/var\(--(primary|accent)\)/);
      }
    });
  });

  it.each(['light', 'dark'] as const)('muted words in a menu clear 4.5:1 in %s mode, on a row at rest and on the one the keyboard is on', (mode) => {
    const ratio = (words: string, ground: string) => contrast(colourOf(`var(${words})`, mode, ''), colourOf(`var(${ground})`, mode, ''));

    expect(ratio('--muted-foreground', '--popover')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('--text-secondary', '--muted')).toBeGreaterThanOrEqual(4.5);
  });

  describe('on a navy panel', () => {
    const NAVY_SELECTOR = '[data-surface="inverse"] {';
    const navyTokens = tokensIn(themeCss.slice(themeCss.indexOf(NAVY_SELECTOR) + NAVY_SELECTOR.length).split('}')[0] ?? '');

    const navy = lightTokens.get('--color-navy-600') ?? '';
    // The notice's faint panel, white at 10% over the navy: the lightest ground words stand on there.
    const panel = over(navy, '#ffffff', 0.1);

    it.each(['light', 'dark'] as const)('a notice and its button read in %s mode: words clear 4.5:1 and each tone\'s mark 3:1', (mode) => {
      const tones = ['danger', 'info', 'success', 'warning'];
      const tooFaint = (names: string[], least: number) =>
        names.filter((name) => !(contrast(colourOf(navyTokens.get(name) ?? '', mode, panel), panel) >= least));

      expect(tooFaint(['--notice-title', '--button-secondary-text', ...tones.map((tone) => `--notice-${tone}-text`)], 4.5)).toEqual([]);
      expect(tooFaint(tones.map((tone) => `--notice-${tone}-mark`), 3)).toEqual([]);
    });

    it.each([
      ['light', '--surface-inverse'],
      ['dark', '--surface-inverse'],
      ['light', '--surface-inverse-deep'],
      ['dark', '--surface-inverse-deep'],
    ] as const)('the accent stays gold in %s mode on %s and clears 4.5:1', (mode, ground) => {
      const fill = colourOf(`var(${ground})`, mode, '');

      expect(navyTokens.get('--text-accent')).toBe('var(--accent-primary)');
      expect(contrast(colourOf('var(--accent-primary)', mode, fill), fill)).toBeGreaterThanOrEqual(4.5);
    });

    it.each(['light', 'dark'] as const)('the loading, empty and failed lines and Try again clear 4.5:1 in %s mode', (mode) => {
      const words = ['--state-text', '--state-error-text', '--button-link-text', '--button-reason-text'];

      expect(words.filter((name) => !(contrast(colourOf(navyTokens.get(name) ?? '', mode, panel), panel) >= 4.5))).toEqual([]);
    });

    it.each([
      ['light', '--color-navy-600'],
      ['dark', '--color-navy-600'],
      ['light', '--color-navy-800'],
      ['dark', '--color-navy-800'],
    ] as const)('every badge\'s words clear 4.5:1 in %s mode on %s, the muted ones included', (mode, panelNavy) => {
      const ground = lightTokens.get(panelNavy) ?? '';
      /** Each badge's ground, and the words on it. */
      const badges: Record<string, [surface: string, words: string]> = {
        ...Object.fromEntries(['active', 'completed', 'danger', 'info', 'neutral', 'warning'].map((tone) => [tone, [`var(--badge-${tone}-surface)`, `--badge-${tone}-text`]])),
        locked: ['var(--badge-neutral-surface)', '--badge-completed-text'],
        placeholder: [ground, '--badge-neutral-text'],
        brandTint: ['color-mix(in srgb, var(--primary) 10%, transparent)', '--badge-active-text'],
      };
      const onNavy = (value: string) => navyTokens.get(/^var\((--[\w-]+)\)$/.exec(value)?.[1] ?? '') ?? value;
      const tooFaint = Object.entries(badges).filter(([, [surface, words]]) => {
        const fill = colourOf(onNavy(surface), mode, ground);
        return !(contrast(colourOf(navyTokens.get(words) ?? '', mode, fill), fill) >= 4.5);
      });

      expect(tooFaint.map(([name]) => name)).toEqual([]);
    });

    it('changes only what a light card inside the panel sets back, so nothing navy is left on it', () => {
      const LIGHT_SELECTOR = '[data-surface="default"] {';
      const setBack = tokensIn(themeCss.slice(themeCss.indexOf(LIGHT_SELECTOR) + LIGHT_SELECTOR.length).split('}')[0] ?? '');

      expect([...navyTokens.keys()].sort()).toEqual([...setBack.keys()].sort());
    });
  });

  describe('the focus ring', () => {
    /** Every block that says which surface a panel is, with the fills that panel is painted in. */
    const blocks = [...themeCss.matchAll(/\[data-surface="([\w-]+)"\] \{([^}]*)\}/g)].map(([, surface, block]) => ({ surface, tokens: tokensIn(block) }));
    const named = (pattern: RegExp) => [...lightTokens.keys()].filter((name) => pattern.test(name));
    const fills: Partial<Record<string, string[]>> = {
      default: ['--background', '--card', '--popover', '--muted', '--surface-row-alt', '--nav-row-league', ...named(/^--status-(active|danger|warning)-surface$/)],
      inverse: ['--color-ink', ...named(/^--(surface-inverse|nav-row-(tools|manage))/)],
    };

    it.each(['light', 'dark'] as const)('has an edge that clears 3:1 in %s mode on every fill of every surface, so the keyboard\'s place shows where gold is too pale', (mode) => {
      const tooFaint = blocks.flatMap(({ surface, tokens }) => (fills[surface] ?? []).filter((name) => {
        const fill = colourOf(`var(${name})`, mode, colourOf(surface === 'inverse' ? 'var(--surface-inverse)' : 'var(--card)', mode, ''));
        return !(contrast(colourOf(tokens.get('--ring-edge') ?? '', mode, fill), fill) >= 3);
      }).map((name) => `${surface} ${name}`));

      expect(blocks.map(({ surface }) => surface).sort()).toEqual(Object.keys(fills).sort());
      expect(blocks.filter(({ surface, tokens }) => fills[surface]?.length === 0 || !tokens.has('--ring'))).toEqual([]);
      expect(tooFaint).toEqual([]);
    });

    it('has no ring colour for a class of its own, so a piece cannot draw a second focus ring', async () => {
      expect(await cssFor('ring-ring focus-visible:ring-ring shadow-focus')).toBe('');
      expect(await cssFor('ring-primary')).toContain('var(--primary)');
    });
  });

  it('draws a badge on a light surface in its status\'s own colours', () => {
    const badgeTokens = [...lightTokens].filter(([name]) => /^--badge-(active|completed|danger|info|neutral|warning)-/.test(name));

    expect(badgeTokens).toHaveLength(18);
    expect(badgeTokens.filter(([name, value]) => value !== `var(${name.replace('--badge-', '--status-')})`)).toEqual([]);
  });

  it('sets leaderboard totals at 18px, a step above the 16px row text, without a colour of their own', () => {
    const scoreTotal = /\.score-total \{([^}]*)\}/.exec(themeCss)?.[1] ?? '';

    expect(scoreTotal).toMatch(/font-size: 1\.125rem;/);
    expect(scoreTotal).not.toMatch(/(^|[^-])color:/);
  });
});
