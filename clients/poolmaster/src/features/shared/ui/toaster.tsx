import { useSyncExternalStore } from "react";
import { Toast, ToastProvider, ToastViewport } from "./toast";
import { dismissToast, getShownToasts, subscribeToToasts } from "@/lib/toast-store";

/**
 * The app's toasts, bottom right: the app-level message. A confirmation closes itself after a
 * few seconds; a `danger` one stays until dismissed. Mounted once at the
 * app root; anything calls `showToast` (or a `useMutationActionWorkflow` success toast).
 *
 * - When a toast shows: completed create, update, lifecycle, copy, invite and delete outcomes. A
 *   write's toast is the `saved` of its definition (`apiWrite` in `@/lib/api-writes`,
 *   `rules/react-ui-rules.md` §4 *Writes*), which also holds its invalidation and log lines.
 *   `showToast` is for an outcome that is not a write (a copied link), and for a write's refusal
 *   whose row or dialog is gone by the time it is known. `useMutationActionWorkflow` is the old
 *   way, going file by file (#3613). The app's one `Toaster` is mounted at the root, so a toast
 *   outlives the dialog it closed or the page it left.
 * - Don't: use a toast for validation the user must fix before submitting; that is an inline
 *   `Notice`, `ServerErrorBar` or `FormModal` error. Never `alert()` or a green success box.
 * - Tests: a test that asserts a toast renders `<Toaster />` beside the component; the setup
 *   clears toasts after each test.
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
