/**
 * The address a page was asked for at, from `proxy.ts` to the render.
 *
 * For a layout, which is told nothing about the segments beneath it. Set on
 * every request `proxy.ts` sees, over whatever a client sent under the same
 * name, so it is only ever that file's word.
 */
export const PATH_HEADER_NAME = "x-balancia-path";
