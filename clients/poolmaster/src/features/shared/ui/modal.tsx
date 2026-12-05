import { displayString } from '@poolmaster/shared/display-strings';
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { Button } from "./button";
import { cn } from "./class-names";
import { Heading } from "./heading";

type ModalProps = {
  children: ReactNode;
  className?: string;
  closeLabel?: string;
  contentClassName?: string;
  description?: ReactNode;
  descriptionId?: string;
  footer?: ReactNode;
  /** Fills a phone's screen, for a dialog that holds a whole page (a pick screen's preview). */
  isFullScreenOnPhone?: boolean;
  isCloseDisabled?: boolean;
  onClose?: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  size?: "sm" | "md" | "lg" | "xl";
  testId?: string;
  title: ReactNode;
  titleId?: string;
};

const modalSizeClassNames = {
  sm: "max-w-lg",
  md: "max-w-2xl",
  lg: "max-w-3xl",
  xl: "max-w-5xl",
};

export function Modal({
  children,
  className,
  closeLabel = displayString('page.shared.modalClose'),
  contentClassName,
  description,
  descriptionId,
  footer,
  isFullScreenOnPhone = false,
  isCloseDisabled = false,
  onClose,
  onOpenChange,
  open,
  size = "md",
  testId,
  title,
  titleId,
}: ModalProps) {
  const returnFocusRef = useRef<HTMLElement | null>(null);
  // Without an id of its own the description still has to name the dialog for screen readers:
  // `aria-describedby` below replaces Radix's own link to it.
  const generatedDescriptionId = useId();
  const resolvedDescriptionId = descriptionId ?? generatedDescriptionId;

  useEffect(() => {
    if (!open || typeof document === "undefined") {
      return;
    }

    const activeElement = document.activeElement;
    returnFocusRef.current =
      activeElement instanceof HTMLElement ? activeElement : null;
  }, [open]);

  function returnFocusToTrigger() {
    const target = returnFocusRef.current;
    returnFocusRef.current = null;

    if (!target || !document.contains(target)) {
      return;
    }

    window.requestAnimationFrame(() => {
      target.focus();
    });
  }

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen && isCloseDisabled) {
      return;
    }

    if (!nextOpen) {
      onClose?.();
      returnFocusToTrigger();
    }

    onOpenChange(nextOpen);
  }

  return (
    <Dialog.Root onOpenChange={handleOpenChange} open={open}>
      <Dialog.Portal>
        <Dialog.Overlay data-testid="modal-backdrop" className="fixed inset-0 z-50 bg-background/70 backdrop-blur-sm" />
        <Dialog.Content
          aria-describedby={description ? resolvedDescriptionId : undefined}
          className={cn(
            // dvh, not vh: on iOS Safari 100vh counts the area under the toolbar, so a tall dialog's
            // buttons would sit behind it.
            "fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-3xl border border-border bg-card p-5 shadow-2xl sm:rounded-4xl sm:p-6",
            modalSizeClassNames[size],
            isFullScreenOnPhone
              ? "max-sm:left-0 max-sm:top-0 max-sm:h-dvh max-sm:max-h-none max-sm:w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0"
              : null,
            className,
          )}
          data-testid={testId}
        >
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0 space-y-2">
              <Dialog.Title asChild>
                <Heading level={2} tone="inherit" variant="section" {...(titleId ? { id: titleId } : {})}>
                  {title}
                </Heading>
              </Dialog.Title>
              {description ? (
                <Dialog.Description
                  className="text-sm text-muted-foreground"
                  id={resolvedDescriptionId}
                >
                  {description}
                </Dialog.Description>
              ) : null}
            </div>
            <Dialog.Close asChild>
              <Button
                aria-label={closeLabel}
                disabled={isCloseDisabled}
                size="icon"
                type="button"
                variant="icon"
              >
                <X aria-hidden size={18} />
              </Button>
            </Dialog.Close>
          </div>

          <div className={cn("mt-6", contentClassName)}>{children}</div>

          {footer ? (
            <div className="mt-6 flex flex-wrap justify-end gap-3">
              {footer}
            </div>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
