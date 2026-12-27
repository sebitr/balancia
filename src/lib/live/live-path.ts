/**
 * The address a page listens on, in one place because two things need it: the
 * page, and the service worker, which has to leave it alone.
 *
 * A worker that answers a stream sits between it and the page for as long as
 * it lasts. The browser stops a worker it finds idle, and the stream with it,
 * and what the page would see is a connection that breaks for no reason.
 */
export function livePath(groupId: string, mark: string | null): string {
  const path = `/api/groups/${encodeURIComponent(groupId)}/live`;
  return mark === null ? path : `${path}?since=${encodeURIComponent(mark)}`;
}

/** Where an open entry form says what is in it; see `share-entry.ts`. */
export function liveEntriesPath(groupId: string): string {
  return `/api/groups/${encodeURIComponent(groupId)}/live/entries`;
}

/** The same for every group, as a `URLPattern` reads it. */
export const LIVE_ENTRIES_PATTERN = "/api/groups/:group/live/entries";

export function isLivePath(pathname: string): boolean {
  return /^\/api\/groups\/[^/]+\/live(\/entries)?$/.test(pathname);
}
