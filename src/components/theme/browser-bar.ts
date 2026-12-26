import {
  DEFAULT_SURFACES,
  isDarkSurface,
  themeColorFor,
} from "@/modules/profile/surface";

/**
 * Gives the browser's bar the colour of the theme on the page: the strip the
 * clock and the battery sit in on a phone, the title bar of the installed app
 * on a computer.
 *
 * The server writes one `theme-color` for each way the device can be set,
 * because that is all it knows: the theme chosen here is in this browser's
 * storage. Left at that, a light Balancia on a dark phone sits under a plum
 * bar. So this adds a tag of its own, and puts it first, because the first one
 * that applies is the one a browser takes. The server's two stay as they are:
 * they are right until this runs, and React goes on owning them.
 *
 * Read off `<html>` and not from the theme provider, since that is where the
 * theme and the dark surface both end up, whichever control changed them.
 */
export function followTheme(): () => void {
  const root = document.documentElement;
  const bar = document.createElement("meta");
  bar.name = "theme-color";

  const sync = () => {
    const { dark } = root.dataset;
    const surface = isDarkSurface(dark) ? dark : DEFAULT_SURFACES.dark;
    bar.content = themeColorFor(
      root.classList.contains("dark") ? surface : "cream",
    );
  };

  const observer = new MutationObserver(sync);
  observer.observe(root, { attributeFilter: ["class", "data-dark"] });
  sync();
  document.head.prepend(bar);

  return () => {
    observer.disconnect();
    bar.remove();
  };
}
