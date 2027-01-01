import { Slot } from "@radix-ui/react-slot";
import type { VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { Link, type LinkProps } from "react-router";
import { AccentMark } from "./accent-mark";
import { buttonVariants } from "./button-variants";
import { placementClassName, type ButtonPlacement } from "./button-placement";
import { cn } from "./class-names";

export type { ButtonPlacement };

type ButtonLook = Omit<VariantProps<typeof buttonVariants>, "className"> & {
  /** For `variant="choice"`: the option is chosen. */
  isSelected?: boolean;
  placement?: ButtonPlacement;
};

export type ButtonProps = Omit<ComponentProps<"button">, "className" | "style"> &
  ButtonLook & {
    asChild?: boolean;
    /**
     * A write this button started is running: a spinner before the same words, `aria-busy`, and
     * presses ignored. It is held with `aria-disabled`, never the native `disabled`, so the
     * keyboard keeps its place on it while it works and afterwards. Set only by the shared pieces that run a write, never by a page, so the
     * `Button` that `index.ts` exports does not take it (#4236).
     */
    busy?: boolean;
    /** In transition (#4236): the old way to say busy. It leaves with its last caller; new code gives the button its `action`. */
    isLoading?: boolean;
  };

function ignorePress(event: { preventDefault: () => void }) {
  event.preventDefault();
}

/** The one busy mark, for a button and a `Switch`: it takes the colour of what it sits in, and stands still for a person who asked for less motion. */
export function BusySpinner({ testId }: { testId: string }) {
  return (
    <span
      aria-hidden="true"
      className="size-3.5 flex-none rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin"
      data-testid={testId}
    />
  );
}

export function Button({
  asChild = false,
  busy = false,
  children,
  disabled,
  isLoading = false,
  isSelected,
  layout,
  onClick,
  placement,
  size,
  type = "button",
  variant,
  ...props
}: ButtonProps) {
  const Component = asChild ? Slot : "button";
  const isBusy = busy || isLoading;

  return (
    <Component
      className={cn(buttonVariants({ layout, size, variant }), placementClassName(placement))}
      data-selected={isSelected || undefined}
      data-variant={variant ?? "primary"}
      aria-busy={isBusy || undefined}
      aria-disabled={isBusy || undefined}
      disabled={disabled}
      // A busy button ignores the press, and as a form's submit button it does not submit either.
      onClick={isBusy ? ignorePress : onClick}
      type={asChild ? undefined : type}
      {...props}
    >
      {/* A slotted child is the one element Slot takes, so it is handed over alone. */}
      {asChild ? children : <>{isBusy ? <BusySpinner testId="button-busy-spinner" /> : null}{variant === "count" ? <AccentMark>{children}</AccentMark> : children}</>}
    </Component>
  );
}

export type LinkButtonProps = Omit<LinkProps, "className" | "style"> &
  Omit<ButtonLook, "isSelected"> & {
    isDisabled?: boolean;
  };

export function LinkButton({
  children,
  isDisabled = false,
  layout,
  placement,
  size,
  variant,
  ...props
}: LinkButtonProps) {
  return (
    <Link
      aria-disabled={isDisabled}
      className={cn(
        buttonVariants({ layout, size, variant }),
        placementClassName(placement),
        isDisabled ? "pointer-events-none opacity-60" : null,
      )}
      data-variant={variant ?? "primary"}
      {...props}
    >
      {variant === "count" ? <AccentMark>{children}</AccentMark> : children}
    </Link>
  );
}
