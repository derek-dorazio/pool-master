import { useCallback, useMemo, useState, type ComponentProps, type ReactNode } from "react";
import { EmailedLinkContext } from "@/lib/emailed-link";
import { StatusPage } from "./status-page";

/**
 * The frame of a page opened from an emailed link that can die: a password reset, an email change
 * undo, an unsubscribe. It draws `deadLink` in the page's place when the link carried no token,
 * or once any write made inside it is refused as a dead link (by the refusal's kind, never a
 * code). The title of `deadLink` then takes the keyboard, and the piece that was pressed says
 * nothing of its own. Any other refusal stays on the page until the next press: a `FormPage` says
 * it in its frame, and a `StatusPage` in a notice above its action.
 *
 * - A screen gives: `token` as it read it (null when there is none), `deadLink` (a `StatusPage`'s
 *   props) and the page as a function of the token: a `FormPage`, or a `StatusPage` whose action
 *   is a write.
 * - A screen cannot give: a state or a callback for the dead link.
 *
 * Do not use it for: a page reached by an ordinary link, or an invite (`PublicInviteJoinPage`).
 */
export function EmailedLinkPage({ children, deadLink, token }: {
  children: (token: string) => ReactNode;
  deadLink: Omit<ComponentProps<typeof StatusPage>, "takesKeyboard">;
  token: string | null;
}) {
  // Kept for as long as the page is mounted: a dead link does not come back to life.
  const [isDead, setIsDead] = useState(false);
  const die = useCallback(() => setIsDead(true), []);
  const [refusal, say] = useState<string | null>(null);
  const linked = useMemo(() => ({ dies: die, refusal, says: say }), [die, refusal]);
  if (token === null || isDead) return <StatusPage {...deadLink} takesKeyboard={isDead} />;
  return <EmailedLinkContext.Provider value={linked}>{children(token)}</EmailedLinkContext.Provider>;
}
