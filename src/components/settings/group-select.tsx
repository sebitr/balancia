import { ChevronDown } from "lucide-react";

export interface GroupChoice {
  readonly id: string;
  readonly name: string;
}

/**
 * Which group a data operation is about, asked from the account's own screen.
 *
 * A native select: the list is short, it is one of a set of controls rather
 * than a screen of its own, and the platform's own picker is better on a phone
 * than anything drawn here. `text-base` is not decoration — Safari zooms the
 * page in on any select below 16px and never zooms back out.
 */
export function GroupSelect({
  id,
  label,
  groups,
  value,
  onChange,
}: {
  id: string;
  label: string;
  groups: readonly GroupChoice[];
  value: string;
  onChange: (groupId: string) => void;
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-xs font-semibold">
        {label}
      </label>
      <div className="relative">
        <select
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="h-10 w-full appearance-none rounded-xl border border-input bg-transparent px-3 pr-9 text-base transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none md:text-sm dark:bg-input/30"
        >
          {groups.map((group) => (
            <option key={group.id} value={group.id}>
              {group.name}
            </option>
          ))}
        </select>
        <ChevronDown
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground"
        />
      </div>
    </div>
  );
}
