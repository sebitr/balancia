import { cn } from "@/lib/utils";

/**
 * The drawings on the empty screens: the mark, caught at different moments.
 *
 * The mark is a dot for what was spent, a rule that divides it and a pan that
 * catches the shares (`brand/wordmark.tsx`). Each of these is the same three
 * parts, and what they are doing says what is missing.
 *
 * The dot is the accent, as it is in the mark; the rest is the muted text
 * colour. Decoration, all of it: the words beside a drawing say everything.
 */
export type EmptyArtName = keyof typeof ART;

const RULE = <rect x="4" y="29" width="56" height="7" rx="3.5" />;
const PAN = <path d="M20 45a12 12 0 0 0 24 0Z" />;

const ART = {
  /** Nothing has come yet: the dot and the pan are only marked out. */
  waiting: (
    <>
      <circle
        cx="32"
        cy="14"
        r="8"
        className="fill-none stroke-primary"
        strokeWidth="2.5"
        strokeDasharray="4 3.2"
      />
      {RULE}
      <path
        d="M20 45a12 12 0 0 0 24 0Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinejoin="round"
        strokeDasharray="4 3.2"
      />
    </>
  ),
  /** Nothing is left to do: the dot has come to rest in the pan. */
  settled: (
    <>
      <rect x="4" y="12" width="56" height="7" rx="3.5" />
      <circle cx="32" cy="33" r="8" className="fill-primary" />
      <path d="M16 43a16 16 0 0 0 32 0Z" />
    </>
  ),
  /** Nobody to share it with: one dot, and room for others beside it. */
  people: (
    <>
      <circle cx="32" cy="14" r="8" className="fill-primary" />
      {[11, 53].map((cx) => (
        <circle
          key={cx}
          cx={cx}
          cy="16"
          r="6"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeDasharray="3.6 2.7"
        />
      ))}
      {RULE}
      {PAN}
    </>
  ),
  /** Nothing to add up: the rule is a baseline, and the columns are short. */
  chart: (
    <>
      <circle cx="49" cy="14" r="6" className="fill-primary" />
      {[
        [11, 34],
        [27.5, 27],
        [44, 38],
      ].map(([x, y]) => (
        <rect
          key={x}
          x={x}
          y={y}
          width="10"
          height={46 - y}
          rx="2.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeDasharray="4 3.2"
        />
      ))}
      <rect x="4" y="50" width="56" height="7" rx="3.5" />
    </>
  ),
  /** Nothing matched: the dot is under a lens. */
  search: (
    <>
      <circle
        cx="32"
        cy="16"
        r="12.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="4"
      />
      <path
        d="m44.2 28.2 4.6 4.6"
        stroke="currentColor"
        strokeWidth="5"
        strokeLinecap="round"
      />
      <circle cx="32" cy="16" r="5" className="fill-primary" />
      <rect x="4" y="38" width="56" height="7" rx="3.5" />
      <path d="M22 51a10 10 0 0 0 20 0Z" />
    </>
  ),
  /** It is not here any more: the dot has rolled off the end of the rule. */
  gone: (
    <>
      <circle
        cx="32"
        cy="14"
        r="8"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeDasharray="4 3.2"
      />
      <rect x="4" y="29" width="48" height="7" rx="3.5" />
      <circle cx="54" cy="52" r="7" className="fill-primary" />
      <path d="M16 45a12 12 0 0 0 24 0Z" />
    </>
  ),
} as const;

export function EmptyArt({
  name,
  className,
}: {
  name: EmptyArtName;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="currentColor"
      aria-hidden="true"
      data-art={name}
      className={cn("size-16 shrink-0 text-muted-foreground/45", className)}
    >
      {ART[name]}
    </svg>
  );
}
