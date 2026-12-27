/**
 * Shows a page's content when it arrives, rather than 0.3 s after its
 * placeholder did.
 *
 * Every screen here streams: the frame and a skeleton first, then the content.
 * React puts the one in the other's place from a small script in the page, and
 * holds that back until 300 ms after its last paint, so that a page arriving
 * in many pieces does not jump about. Ours comes in two, and the second is
 * usually there before the first is drawn. On a slow phone the app opened with
 * its balances at 0.70 s, having had them since 0.15 s; without the wait it is
 * 0.45 s.
 *
 * React has no setting for this. It keeps the time of its last paint in a
 * global, `$RT`, and with no number there it reveals at the next frame, which
 * is what it does for a page that has not painted yet. So that is what it is
 * always told. Should React rename it, this does nothing and the wait is back,
 * and `reveal-at-once.test.ts` says so by running React's own page.
 *
 * It is the first load of a page only. Moving between screens is the browser's
 * React, which has the same wait and nowhere to say otherwise.
 */
export const REVEAL_AT_ONCE =
  'Object.defineProperty(window,"$RT",{get:function(){},set:function(){}})';
