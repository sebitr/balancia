"use client";

import { useId, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Collapse } from "@/components/ui/collapse";
import { SECTION_HEADING } from "@/components/ui/section-heading";
import { cn } from "@/lib/utils";

/** A section whose heading opens it. Closed until asked. */
export function Fold({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <section>
      <h2>
        <button
          type="button"
          onClick={() => setOpen((was) => !was)}
          aria-expanded={open}
          aria-controls={id}
          className={cn(
            SECTION_HEADING,
            "flex min-h-11 w-full items-center justify-between gap-3 border-t text-left transition-colors hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none",
          )}
        >
          {label}
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
              open && "rotate-180",
            )}
          />
        </button>
      </h2>
      <Collapse id={id} open={open}>
        {children}
      </Collapse>
    </section>
  );
}
