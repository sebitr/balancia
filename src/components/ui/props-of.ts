import type * as React from "react";

/**
 * The props of a Base UI part, with `className` and `style` as plain values.
 *
 * Base UI also takes either as a function of the part's state. The components
 * here merge a caller's classes into their own with `cn`, which would drop a
 * function without a word, so the type does not offer one. State is styled
 * from the attributes every part carries instead: `data-open`, `data-checked`,
 * `data-highlighted`.
 */
export type PropsOf<Part extends React.ElementType> = Omit<
  React.ComponentProps<Part>,
  "className" | "style"
> & {
  className?: string;
  style?: React.CSSProperties;
};
