import { render, screen } from '@testing-library/react';
import { Award } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { Icon } from './icon';

describe('Icon', () => {
  it('draws the icon hidden from screen readers, in the colour of the text around it by default', () => {
    render(<Icon data-testid="award" icon={Award} size={16} />);

    const icon = screen.getByTestId('award');
    expect(icon).toHaveAttribute('aria-hidden', 'true');
    expect(icon).not.toHaveAttribute('data-tone');
    expect(icon).toHaveAttribute('width', '16');
  });

  it.each([
    ['muted'],
    ['primary'],
    ['danger'],
    ['default'],
    ['done'],
  ] as const)('says the %s tone it was given', (tone) => {
    render(<Icon data-testid="award" icon={Award} tone={tone} />);

    expect(screen.getByTestId('award')).toHaveAttribute('data-tone', tone);
  });

  it('says no tone when told to take the colour of the text around it', () => {
    render(<Icon data-testid="award" icon={Award} tone="inherit" />);

    expect(screen.getByTestId('award')).not.toHaveAttribute('data-tone');
  });

  it('lets a page set no class or style on an icon', () => {
    // @ts-expect-error an icon's look is its tone and size
    const classed = <Icon className="size-9" icon={Award} />;
    // @ts-expect-error an icon's look is its tone and size, inline styles included
    const styled = <Icon icon={Award} style={{ opacity: 0.5 }} />;
    expect([classed, styled]).toHaveLength(2);
  });
});
