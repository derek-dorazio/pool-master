import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ManagePageHeader } from './manage-page-header';

// A Manage page's header: the shared page header with the page's (?) right after its title.

describe('ManagePageHeader', () => {
  it('puts the page\'s (?) after its title, named for a screen reader and keyed by the header\'s test id', () => {
    render(<ManagePageHeader help="Every open finding." helpLabel="About findings" testId="root-admin-findings-header" title="Findings" />);

    expect(screen.getByRole('heading', { name: 'Findings' })).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-findings-header-help')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'About findings' })).toBeInTheDocument();
  });

  it('keys the (?) by a Manage page default when the header has no test id', () => {
    render(<ManagePageHeader help="Every plan." helpLabel="About plans" title="Plans" />);

    expect(screen.getByTestId('root-admin-page-help')).toBeInTheDocument();
  });
});
