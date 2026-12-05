import * as ToastPrimitive from "@radix-ui/react-toast";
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

export function Toast({
  className,
  description,
  title,
  tone = "default",
  ...props
}: ToastProps) {
  return (
    <ToastPrimitive.Root
      className={cn(
        "rounded-2xl border bg-card p-4 text-sm shadow-xl",
        toastToneClassName(tone),
        className,
      )}
      {...props}
    >
      <ToastPrimitive.Title className="font-semibold text-foreground">
        {title}
      </ToastPrimitive.Title>
      {description ? (
        <ToastPrimitive.Description className="mt-1 text-muted-foreground">
          {description}
        </ToastPrimitive.Description>
      ) : null}
    </ToastPrimitive.Root>
  );
}
