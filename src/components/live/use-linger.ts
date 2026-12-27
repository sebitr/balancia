"use client";

import { useEffect, useState } from "react";

/**
 * The last thing there was to show, for the moment it takes to leave.
 *
 * By the clock and not by the end of an animation: with reduced motion there
 * is no animation, and nothing here may stay because one never ended.
 * `value` has to be the same object for as long as it says the same thing.
 */
export function useLinger<T>(
  value: T | null,
  leaveMs: number,
): { readonly shown: T | null; readonly leaving: boolean } {
  const [last, setLast] = useState(value);
  if (value !== null && value !== last) setLast(value);
  useEffect(() => {
    if (value !== null || last === null) return;
    const timer = setTimeout(() => setLast(null), leaveMs);
    return () => clearTimeout(timer);
  }, [value, last, leaveMs]);
  return { shown: value ?? last, leaving: value === null };
}
