"use client";

import { useEffect } from "react";
import { forgetPages } from "@/lib/offline/forget";
import { handOver } from "@/lib/offline/handover";

/**
 * Tells the device who is signed in, so that what it kept for somebody else
 * goes. Mounted by the layouts that have already resolved the actor.
 */
export function DeviceHandover({ userId }: { userId: string | null }) {
  useEffect(() => {
    void handOver(userId);
  }, [userId]);

  return null;
}

/**
 * On the sign-in screens: a server drew one, so nobody's session is live here.
 *
 * The cached pages go now rather than once somebody is in. Signing in through
 * another site comes back as a full load, which the service worker may answer
 * from that cache when the server is slow.
 */
export function DeviceSignedOut() {
  useEffect(() => {
    void forgetPages();
  }, []);

  return null;
}
