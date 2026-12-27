/**
 * What closes the page off while it is up: every scrim, and an open menu,
 * which swallows the next press wherever it lands.
 *
 * `data-slot` rather than anything Base UI writes, so that it is these
 * components that say what they are.
 */
const SEALS = [
  '[data-slot="sheet-overlay"]',
  '[data-slot="dialog-overlay"]',
  '[data-slot="alert-dialog-overlay"]',
  '[data-slot="dropdown-menu-content"]',
].join(", ");

/**
 * Whether something modal is over the page, from the moment it opens until it
 * has finished sliding away.
 */
export function isPageSealed(): boolean {
  return document.querySelector(SEALS) !== null;
}
