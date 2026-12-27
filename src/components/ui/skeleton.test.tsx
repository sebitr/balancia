import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { Skeleton } from "./skeleton";

it("has a light run across it, and does not blink", () => {
  const { container } = render(<Skeleton className="h-4 w-20" />);
  expect(container.firstChild).toHaveClass("motion-shimmer", "h-4", "w-20");
  expect(container.firstChild).not.toHaveClass("animate-pulse");
});
