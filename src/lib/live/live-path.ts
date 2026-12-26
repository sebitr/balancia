/**
 * The address a page listens on, in one place because two things need it: the
 * page, and the service worker, which has to leave it alone.
 *
 * A worker that answers a stream sits between it and the page for as long as
 * it lasts. The browser stops a worker it finds idle, and the stream with it,
 * and what the page would see is a connection that breaks for no reason.
 */
export function livePath(groupId: string, mark: string): string {
  return `/api/groups/${encodeURIComponent(groupId)}/live?since=${encodeURIComponent(mark)}`;
}

export function isLivePath(pathname: string): boolean {
  return /^\/api\/groups\/[^/]+\/live$/.test(pathname);
}
