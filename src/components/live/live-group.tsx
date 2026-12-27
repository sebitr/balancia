"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { listenToGroup } from "@/lib/live/listen";
import type { LiveEntry } from "@/modules/live/entry-shape";

/**
 * The entries other people in the open group are adding or editing, for every
 * screen of it that shows them.
 *
 * They arrive on the stream a page already holds to hear of changes
 * (`LiveChanges`), which hands them over with `useLiveSource`. A screen that
 * holds none, such as an entry or a form reached by its address, still wants
 * to know who else is at it, so one is opened here for as long as anybody
 * asks. Never two: a browser allows a server six connections in all.
 */

interface Told {
  readonly groupId: string;
  readonly entries: readonly LiveEntry[];
  /** Somebody was adding this a moment ago, and it is in the group now. */
  readonly justSaved: LiveEntry | null;
}

interface LiveGroup {
  readonly groupId: string;
  /** Whether this reader's own forms may say what is in them. */
  readonly sharing: boolean;
  readonly publish: (entries: readonly LiveEntry[]) => void;
  /** Counts somebody in; the answer counts them out again. */
  readonly ask: () => () => void;
  readonly supply: () => () => void;
}

/** Long enough to read three words; see `live-check` in `globals.css`. */
const JUST_SAVED_MS = 3_000;

const NOBODY: readonly LiveEntry[] = [];
const GroupContext = createContext<LiveGroup | null>(null);
const ToldContext = createContext<Told | null>(null);

/** The same people saying the same things, however long they have left. */
const gist = (entries: readonly LiveEntry[]) =>
  JSON.stringify(entries.map((entry) => ({ ...entry, ttl: 0 })));

export function LiveGroupProvider({
  groupId,
  enabled,
  sharing,
  children,
}: {
  groupId: string;
  /** False in a demo, whose groups have one person in them. */
  enabled: boolean;
  sharing: boolean;
  children: ReactNode;
}) {
  const [told, setTold] = useState<Told>({
    groupId,
    entries: NOBODY,
    justSaved: null,
  });
  const [asking, setAsking] = useState(0);
  const [supplying, setSupplying] = useState(0);
  const expiry = useRef<ReturnType<typeof setTimeout>>(undefined);
  const praise = useRef<ReturnType<typeof setTimeout>>(undefined);

  const publish = useCallback(
    function tell(entries: readonly LiveEntry[]) {
      // Told again on every beat for as long as it is true, so an entry whose
      // time runs out is one nobody could tell us about: this page lost its
      // connection, or that one did.
      clearTimeout(expiry.current);
      if (entries.length > 0) {
        const heardAt = Date.now();
        const soonest = Math.min(...entries.map((entry) => entry.ttl)) * 1_000;
        expiry.current = setTimeout(() => {
          const passed = (Date.now() - heardAt) / 1_000;
          tell(
            entries
              .map((entry) => ({ ...entry, ttl: entry.ttl - passed }))
              .filter((entry) => entry.ttl > 0),
          );
        }, soonest);
      }
      setTold((before) => {
        const was = before.groupId === groupId ? before.entries : NOBODY;
        const saved = entries.find(
          (entry) =>
            entry.state === "saved" &&
            was.some(({ id, state }) => id === entry.id && state === "adding"),
        );
        if (
          !saved &&
          before.groupId === groupId &&
          gist(was) === gist(entries)
        ) {
          return before;
        }
        return {
          groupId,
          entries,
          justSaved:
            saved ?? (before.groupId === groupId ? before.justSaved : null),
        };
      });
    },
    [groupId],
  );

  const { justSaved } = told;
  useEffect(() => {
    if (!justSaved) return;
    praise.current = setTimeout(
      () => setTold((now) => ({ ...now, justSaved: null })),
      JUST_SAVED_MS,
    );
    return () => clearTimeout(praise.current);
  }, [justSaved]);

  useEffect(() => () => clearTimeout(expiry.current), [groupId]);

  const alone = enabled && asking > 0 && supplying === 0;
  useEffect(() => {
    if (!alone) return;
    return listenToGroup({ groupId, mark: null, onEntries: publish });
  }, [alone, groupId, publish]);

  const group = useMemo(() => {
    const counting = (set: typeof setAsking) => () => {
      set((count) => count + 1);
      return () => set((count) => count - 1);
    };
    return {
      groupId,
      sharing: enabled && sharing,
      publish,
      ask: counting(setAsking),
      supply: counting(setSupplying),
    };
  }, [groupId, enabled, sharing, publish]);

  return (
    <GroupContext.Provider value={group}>
      <ToldContext.Provider value={told}>{children}</ToldContext.Provider>
    </GroupContext.Provider>
  );
}

/** The group whose entries may be spoken of here; null outside one. */
export function useLiveGroup(): Pick<LiveGroup, "groupId" | "sharing"> | null {
  return useContext(GroupContext);
}

/** What a page that holds a stream does with the entries it is told of. */
export function useLiveSource(): LiveGroup["publish"] | undefined {
  const group = useContext(GroupContext);
  const supply = group?.supply;
  useEffect(() => supply?.(), [supply]);
  return group?.publish;
}

function useTold(): Told | null {
  const group = useContext(GroupContext);
  const told = useContext(ToldContext);
  const ask = group?.ask;
  useEffect(() => ask?.(), [ask]);
  return told && group && told.groupId === group.groupId ? told : null;
}

/** Everybody else's open forms. Empty outside a group, and in a demo. */
export function useLiveEntries(): readonly LiveEntry[] {
  return useTold()?.entries ?? NOBODY;
}

/** The entry somebody was seen adding and has just saved, for a moment. */
export function useJustAdded(): LiveEntry | null {
  return useTold()?.justSaved ?? null;
}
