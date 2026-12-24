import type { ReactNode } from "react";
import { EmptyArt, type EmptyArtName } from "@/components/ui/empty-art";
import { cn } from "@/lib/utils";

/**
 * Empty state: an explanation and a way forward, never a bare "no data".
 */
export function EmptyState({
  art,
  title,
  description,
  action,
  className,
}: {
  /** Which drawing says what is missing; see `empty-art.tsx`. */
  art: EmptyArtName;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-12 text-center",
        className,
      )}
    >
      <EmptyArt name={art} />
      <h2 className="font-medium">{title}</h2>
      {description && (
        <p className="max-w-sm text-sm text-pretty text-muted-foreground">
          {description}
        </p>
      )}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
