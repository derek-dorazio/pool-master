import { useSyncExternalStore } from "react";
import { Toast, ToastProvider, ToastViewport } from "./toast";
import { dismissToast, getShownToasts, subscribeToToasts } from "@/lib/toast-store";

/**
 * The app's toasts, bottom right: the app-level message. A confirmation closes itself after a
 * few seconds; a `danger` one stays until dismissed. Mounted once at the
 * app root; anything calls `showToast` (or a `useMutationActionWorkflow` success toast).
 */
export function Toaster() {
  const toasts = useSyncExternalStore(subscribeToToasts, getShownToasts, getShownToasts);
  return (
    <ToastProvider>
      {toasts.map((toast) => (
        <Toast
          data-testid="app-toast"
          description={toast.description}
          key={toast.id}
          // A shown toast is always open, so the one change it reports is closing.
          onOpenChange={() => dismissToast(toast.id)}
          open
          title={toast.title}
          tone={toast.tone}
        />
      ))}
      <ToastViewport data-testid="app-toast-viewport" />
    </ToastProvider>
  );
}
