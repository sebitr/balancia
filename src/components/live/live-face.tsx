import { Check, Pencil } from "lucide-react";
import { MemberAvatar } from "@/components/entries/pills";
import { cn } from "@/lib/utils";
import type { LivePerson } from "@/modules/live/entry-shape";

/**
 * Somebody's face with what they are doing on its corner: a pencil while they
 * write, a check once they have saved.
 *
 * `beat` is what they have written so far. A new one makes the pencil
 * scribble, once, which is how a reader looking elsewhere learns that the
 * words beside it are new. All of it is decoration to a screen reader: the
 * sentence next to the face says who and what.
 */
export function LiveFace({
  who,
  doing,
  beat = "",
  className,
  badgeClassName,
}: {
  who: LivePerson;
  doing: "writing" | "saved";
  beat?: string;
  className?: string;
  badgeClassName?: string;
}) {
  const Glyph = doing === "saved" ? Check : Pencil;
  return (
    <span aria-hidden="true" className="relative flex shrink-0">
      <MemberAvatar
        name={who.name}
        hueKey={who.id}
        className={cn("size-9", className)}
      />
      <span
        className={cn(
          "absolute -right-1 -bottom-1 flex size-[18px] items-center justify-center rounded-full ring-2 ring-card",
          doing === "saved"
            ? "live-check bg-primary text-primary-foreground"
            : "bg-secondary text-secondary-foreground",
          badgeClassName,
        )}
      >
        <Glyph
          key={doing === "writing" ? beat : "saved"}
          strokeWidth={doing === "saved" ? 3 : 2}
          className={cn("size-2.5", doing === "writing" && "live-scribble")}
        />
      </span>
    </span>
  );
}

/** Three dots that hop in turn for as long as somebody is at it. */
export function LiveDots({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("inline-flex shrink-0 live-dots gap-[3px]", className)}
    >
      <span className="size-1 rounded-full bg-primary" />
      <span className="size-1 rounded-full bg-primary" />
      <span className="size-1 rounded-full bg-primary" />
    </span>
  );
}
