import { displayString } from '@poolmaster/contract/display-strings';
import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button, type ButtonProps } from "./button";
import { copyToClipboard } from "./clipboard";
import { InlineError } from "./state";

/** How long "Copied" shows before the button goes back to its label. */
const COPIED_RESET_MS = 2000;

type CopyState = "copied" | "failed" | "idle";

export type CopyButtonProps = Pick<ButtonProps, "disabled" | "placement" | "size" | "variant"> & {
  /** What lands on the clipboard. */
  text: string;
  /** The button's words; an icon-only button uses them as its accessible name. */
  label: string;
  copiedLabel?: string;
  /** Shown under the button when the browser refuses the clipboard, so the reader can copy by hand. */
  failedMessage?: string;
  /** Just the copy icon, for a tight spot such as a table row or beside a code. */
  iconOnly?: boolean;
  testId?: string;
};

/**
 * Copies `text` and says so: an icon-only button's copy icon turns to a check, a labelled one's
 * words to `copiedLabel`, for a moment. A labelled one has no icon, so a long label such as
 * "Share with your commissioner" still fits a phone on one line. When the clipboard is refused
 * (an insecure origin, a denied permission) it says that instead, in place, and logs it.
 *
 * - Props that matter: `text`, `label`, `iconOnly` in a tight spot.
 * - Don't: call `navigator.clipboard` in feature code.
 */
export function CopyButton({
  placement,
  copiedLabel = displayString('page.shared.copyCopied'),
  disabled,
  failedMessage = displayString('page.shared.copyFailed'),
  iconOnly = false,
  label,
  size,
  testId,
  text,
  variant = "secondary",
}: CopyButtonProps) {
  const [copyState, setCopyState] = useState<CopyState>("idle");

  useEffect(() => {
    if (copyState !== "copied") {
      return;
    }
    const timer = setTimeout(() => setCopyState("idle"), COPIED_RESET_MS);
    return () => clearTimeout(timer);
  }, [copyState]);

  async function handleCopy() {
    setCopyState((await copyToClipboard(text)) ? "copied" : "failed");
  }

  const isCopied = copyState === "copied";
  const Icon = isCopied ? Check : Copy;

  return (
    // `relative` keeps the sr-only status, which is absolutely positioned, anchored here instead of
    // on a far ancestor, where it once widened the invite rows past a phone's width.
    <span className="relative inline-flex flex-col gap-1">
      <Button
        aria-label={iconOnly ? label : undefined}
        placement={placement}
        data-testid={testId}
        disabled={disabled}
        onClick={() => void handleCopy()}
        size={size ?? (iconOnly ? "icon" : "md")}
        title={iconOnly ? label : undefined}
        type="button"
        variant={variant}
      >
        {iconOnly ? <Icon aria-hidden size={16} /> : isCopied ? copiedLabel : label}
      </Button>
      {/* A focused button's own text change is not reliably announced, so both kinds say it here. */}
      <span className="sr-only" role="status">
        {isCopied ? copiedLabel : ""}
      </span>
      {copyState === "failed" ? (
        <div className="min-w-40 max-w-xs whitespace-normal">
          <InlineError testId={testId ? `${testId}-failed` : undefined}>
            {failedMessage}
          </InlineError>
        </div>
      ) : null}
    </span>
  );
}
