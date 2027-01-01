import { render, screen } from '@testing-library/react';
import { MemoryRouter, Link } from 'react-router';
import { describe, expect, it } from 'vitest';
import { Text } from './text';

describe('Text', () => {
  it('is a span with no tone by default', () => {
    render(<Text>Picks lock at the first tee time.</Text>);

    const text = screen.getByText('Picks lock at the first tee time.');
    expect(text.tagName).toBe('SPAN');
    expect(text).not.toHaveAttribute('data-tone');
  });

  it.each(['default', 'muted', 'danger', 'primary', 'onInverseMuted'] as const)('says the %s tone it was given', (tone) => {
    render(<Text tone={tone} variant="meta">Line</Text>);

    expect(screen.getByText('Line')).toHaveAttribute('data-tone', tone);
  });

  it('draws on its child when asked, so a linked name stays one link', () => {
    render(
      <MemoryRouter>
        <Text asChild variant="strong" weight="semibold"><Link to="/teams/1">Casey Crushers</Link></Text>
      </MemoryRouter>,
    );

    const link = screen.getByRole('link', { name: 'Casey Crushers' });
    expect(link).toHaveAttribute('href', '/teams/1');
      });

  it('renders as the element asked for, such as a paragraph', () => {
    render(<Text as="p">A paragraph</Text>);

    expect(screen.getByText('A paragraph').tagName).toBe('P');
  });

  it('shows the whole of a cut-short line on hover, unless it is given words of its own', () => {
    render(<><Text truncate>A very long entry name</Text><Text title="Whole" truncate>Cut</Text><Text>Plain</Text></>);

    expect(screen.getByText('A very long entry name')).toHaveAttribute('title', 'A very long entry name');
    expect(screen.getByText('Cut')).toHaveAttribute('title', 'Whole');
    expect(screen.getByText('Plain')).not.toHaveAttribute('title');
  });

  it('refuses a page\'s class or style when it is compiled', () => {
    // @ts-expect-error the text owns its look
    render(<Text className="p-1">One</Text>);
    // @ts-expect-error the text owns its look, inline styles included
    render(<Text style={{ padding: 3 }}>Two</Text>);

    expect(screen.getByText('One').tagName).toBe('SPAN');
  });
});
