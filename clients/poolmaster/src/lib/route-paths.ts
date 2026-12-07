/** Whether the page at `pathname` is `path` itself or one of its sub-pages: what keeps a tab or menu item lit. */
export function isAtOrUnder(pathname: string, path: string): boolean {
  return pathname === path || pathname.startsWith(`${path}/`);
}
