"use client";

import { useEffect } from "react";
import { saveCopy, type EntryCopy } from "@/lib/offline/entry-copies";

/**
 * Keeps the expense on screen on this device, as its edit form would read it,
 * so it can be changed with no network. Mounted by the expense's own screen.
 */
export function EntryCopyCapture(props: Omit<EntryCopy, "capturedAt">) {
  // One string as the only dependency, for the reason in `SnapshotCapture`.
  const serialized = JSON.stringify(props);

  useEffect(() => {
    void saveCopy({
      ...(JSON.parse(serialized) as Omit<EntryCopy, "capturedAt">),
      capturedAt: Date.now(),
    });
  }, [serialized]);

  return null;
}
