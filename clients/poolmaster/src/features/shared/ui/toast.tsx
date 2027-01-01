import { displayString } from "@poolmaster/contract/display-strings";
import * as ToastPrimitive from "@radix-ui/react-toast";
import { X } from "lucide-react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { cn } from "./class-names";

export const ToastProvider = ToastPrimitive.Provider;

export function ToastViewport({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof ToastPrimitive.Viewport>) {
  return (
    <ToastPrimitive.Viewport
      className={cn(
        // z-[60], above the dialogs' z-50: the viewport sits in the app root and a dialog is
        // portalled after it, so at the same level a dialog's backdrop hid the toasts it raised.
        "fixed bottom-4 right-4 z-[60] flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-3",
        className,
      )}
      {...props}
    />
  );
}

type ToastProps = Omit<ComponentPropsWithoutRef<typeof ToastPrimitive.Root>, "title"> & {
  description?: ReactNode;
  title: ReactNode;
  tone?: "default" | "danger" | "success";
};

/**
 * A toast floats over the page, so it is opaque: the card colour, with the tone's status tint
 * laid over it as a background image.
 */
function toastToneClassName(tone: ToastProps["tone"]) {
  if (tone === "danger") {
    return "border-[color:var(--status-danger-border)] [background-image:linear-gradient(var(--status-danger-surface),var(--status-danger-surface))]";
  }

  if (tone === "success") {
    return "border-[color:var(--status-active-border)] [background-image:linear-gradient(var(--status-active-surface),var(--status-active-surface))]";
  }

  return "border-border";
}

/**
 * A `danger` toast says something did not happen, so it stays until the person dismisses it: it
 * is the app-level message for a failure with no form or dialog to show it in (#4236). Every
 * other toast confirms and closes itself after a few seconds.
 */
export function Toast({
  className,
  description,
  title,
  tone = "default",
  ...props
}: ToastProps) {
  return (
    <ToastPrimitive.Root
      data-tone={tone}
      className={cn(
        "rounded-2xl border bg-card p-4 text-sm shadow-xl",
        toastToneClassName(tone),
        tone === "danger" ? "flex items-start gap-3" : null,
        className,
      )}
      duration={tone === "danger" ? Infinity : undefined}
      {...props}
    >
      <div className="min-w-0 flex-1">
      <ToastPrimitive.Title className="font-semibold text-foreground">
        {title}
      </ToastPrimitive.Title>
      {description ? (
        <ToastPrimitive.Description className="mt-1 text-muted-foreground">
          {description}
        </ToastPrimitive.Description>
      ) : null}
      </div>
      {tone === "danger" ? (
        <ToastPrimitive.Close
          aria-label={displayString('page.shared.toastDismiss')}
          // 44px square on a phone, so a thumb can dismiss it.
          className="inline-flex flex-none items-center justify-center rounded-md p-1 text-muted-foreground hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:min-h-11 max-sm:min-w-11"
          data-testid="app-toast-dismiss"
        >
          <X aria-hidden="true" className="size-4" />
        </ToastPrimitive.Close>
      ) : null}
    </ToastPrimitive.Root>
  );
}
