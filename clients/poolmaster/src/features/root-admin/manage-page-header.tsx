import type { ReactNode } from 'react';
import { HelpTip, PageHeader, type PageHeaderProps } from '@/features/shared/ui';

/** `PageHeader`'s props, each of its variants kept, less the title's aside, which is the (?). */
type HeaderProps = PageHeaderProps extends infer Variant ? (Variant extends unknown ? Omit<Variant, 'titleAside'> : never) : never;

type ManagePageHeaderProps = HeaderProps & {
  /** One to three plain sentences on what the page is for and how it works. */
  help: ReactNode;
  /** What it explains, for a screen reader: "About findings". */
  helpLabel: string;
};

/**
 * A Manage page's header: the shared `PageHeader` with the page's (?) right after its title
 * (rules/ux-rules.md §12 item 14). Every Manage page uses it, never a plain `PageHeader`, so
 * every page explains itself the same way: `help` is required here, and review holds that each
 * Manage page uses this header. Grid columns keep their own (i).
 */
export function ManagePageHeader({ help, helpLabel, ...header }: ManagePageHeaderProps) {
  const helpTestId = header.testId === undefined ? 'root-admin-page-help' : `${header.testId}-help`;
  return (
    <PageHeader
      {...header}
      titleAside={(
        <HelpTip label={helpLabel} testId={helpTestId}>
          {help}
        </HelpTip>
      )}
    />
  );
}
