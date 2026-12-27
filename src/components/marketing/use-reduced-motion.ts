"use client";

import { useSyncExternalStore } from "react";

/*
 * Whether the reader asked for less motion, for a component that renders
 * something different when they did.
 *
 * Not `motion`'s hook of the same name: that one answers on the client's first
 * render, which the server could not know, and hydrating a page that differs
 * from the one it sent is an error (React #418). This one gives the server's
 * answer through hydration and the reader's straight after.
 */
const QUERY = "(prefers-reduced-motion: reduce)";

function subscribe(onChange: () => void): () => void {
  const media = window.matchMedia?.(QUERY);
  media?.addEventListener?.("change", onChange);
  return () => media?.removeEventListener?.("change", onChange);
}

function getSnapshot(): boolean {
  return window.matchMedia?.(QUERY).matches ?? false;
}

function getServerSnapshot(): boolean {
  return false;
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
