import { cn } from "./class-names";
import { displayString } from '@poolmaster/contract/display-strings';
import { CopyButton } from "./copy-button";
import { Row } from "./layout";
import { Text } from "./text";
import { Tile } from "./tile";

type WebAddressBoxProps = {
  /** The full address, origin included: it is what Copy puts on the clipboard. */
  url: string;
  /**
   * Whether the address answers yet. Until it does (a league still being created) the address
   * looks like a link but does not open, since it would show a missing page; Copy still works.
   */
  isLive: boolean;
  /** Why the address doesn't open yet, shown on hover while it isn't live. */
  notLiveHint?: string;
  testId?: string;
};

const ADDRESS_CLASS_NAME = "min-w-0 break-all rounded-sm underline underline-offset-4";

/** The address as people read it: no `https://`, nothing after it. */
function displayAddress(url: string) {
  return url.replace(/^https?:\/\//, "");
}

/**
 * A web address someone will share: the full address in bold, underlined, opening in a new tab
 * once it is live, beside a Copy button. Clearly louder than a field's helper text, because the
 * address is what the reader came for.
 *
 * - Props that matter: `url` (the full address, which Copy puts on the clipboard), `isLive`,
 *   `notLiveHint` for why it doesn't open yet.
 */
export function WebAddressBox({ isLive, notLiveHint, testId, url }: WebAddressBoxProps) {
  const address = displayAddress(url);
  return (
    <Tile data-testid={testId} padding="sm" variant="subtle">
      <Row gap="normal" justify="between">
        <Text
          asChild
          size="base"
          variant="strong"
          weight="bold"
        >
          {isLive ? (
            <a className={cn(ADDRESS_CLASS_NAME, "focus-ring")} data-testid={testId ? `${testId}-link` : undefined} href={url} rel="noopener noreferrer" target="_blank">
              {address}
            </a>
          ) : (
            <span
              aria-disabled="true"
              className={ADDRESS_CLASS_NAME}
              data-testid={testId ? `${testId}-link` : undefined}
              title={notLiveHint}
            >
              {address}
            </span>
          )}
        </Text>
        <CopyButton label={displayString('page.shared.webAddressBoxCopy')} size="sm" testId={testId ? `${testId}-copy` : undefined} text={url} />
      </Row>
    </Tile>
  );
}
