"use client";

import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";

/**
 * A phone's way to the explanation a desk has beside the figures. The words
 * are the page's, handed in, so that both widths say the same ones.
 */
export function HowCalculated({
  title,
  dismiss,
  children,
}: {
  title: string;
  dismiss: string;
  children: ReactNode;
}) {
  return (
    <Sheet>
      <SheetTrigger className="tap-target flex w-fit items-center gap-1 rounded-sm text-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none lg:hidden">
        {title}
        <ChevronRight aria-hidden="true" className="size-4" />
      </SheetTrigger>
      <SheetContent
        side="bottom"
        desk="sm"
        className="rounded-t-3xl px-5 pb-[calc(1.375rem+env(safe-area-inset-bottom))]"
      >
        <SheetHeader className="px-0 pb-0">
          <SheetTitle className="text-lg font-semibold">{title}</SheetTitle>
        </SheetHeader>
        {children}
        <SheetClose
          render={<Button className="h-11 w-full rounded-xl font-semibold" />}
        >
          {dismiss}
        </SheetClose>
      </SheetContent>
    </Sheet>
  );
}
