import * as React from "react";
import { mergeProps } from "@base-ui/react/merge-props";

/**
 * Draws a component as another element: a `Button` as a `Link`.
 *
 * The same `render` prop every Base UI part takes, for the two components here
 * that are not one. Base UI has a hook for this, `useRender`, and it cannot be
 * used for them: `Button` and `Badge` are drawn by server components all over
 * the app, and that hook keeps refs. Its own `Button` is no way round it
 * either, since it would tell a screen reader that a link is a button.
 *
 * What the element says for itself wins, as it does in Base UI. Classes are
 * joined, styles merged, and where both have a handler both run, the
 * element's first.
 */
export function useRenderElement(
  render: React.ReactElement,
  {
    ref,
    ...props
  }: React.ComponentProps<"button"> | React.ComponentProps<"span">,
): React.ReactElement {
  const own = (render as React.ReactElement<React.ComponentProps<"button">>)
    .props;
  const ownRef = own.ref as React.Ref<HTMLElement> | undefined;
  const outerRef = ref as React.Ref<HTMLElement> | undefined;
  // Memoised, because a ref that changes is taken off and put back on: a
  // popup's trigger would hear that its button had gone on every render.
  // `useMemo` is one of the hooks a server component may call.
  const both = React.useMemo(
    () => mergeRefs(outerRef, ownRef),
    [outerRef, ownRef],
  );

  return React.cloneElement(render, {
    ...mergeProps<"button">(props as React.ComponentProps<"button">, own),
    ...(both ? { ref: both } : null),
  } as React.Attributes);
}

function mergeRefs(
  a: React.Ref<HTMLElement> | undefined,
  b: React.Ref<HTMLElement> | undefined,
): React.Ref<HTMLElement> | undefined {
  if (!a || !b) return a || b;
  return (node) => {
    const undo = [a, b].map((ref) => attach(ref, node));
    return () => undo.forEach((detach) => detach());
  };
}

function attach(ref: React.Ref<HTMLElement>, node: HTMLElement | null) {
  if (typeof ref === "function") {
    const cleanup = ref(node);
    return typeof cleanup === "function" ? cleanup : () => void ref(null);
  }
  if (ref) ref.current = node;
  return () => {
    if (ref) ref.current = null;
  };
}
