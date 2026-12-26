"use client";

import { useEffect, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { trackInputModality } from "@/components/motion/input-modality";
import { followTheme } from "@/components/theme/browser-bar";

/**
 * Client-side providers.
 *
 * TanStack Query is here only for the few client workflows that genuinely
 * benefit from cache management — currently passkey management, whose list
 * changes in response to a browser-only WebAuthn ceremony. Page data is loaded
 * by Server Components, not fetched here.
 */
export function Providers({
  children,
  nonce,
}: {
  children: ReactNode;
  /**
   * The request's CSP nonce. The theme provider writes an inline script
   * that applies the stored theme before paint, and under a strict-dynamic
   * policy that script runs only if it carries the nonce.
   */
  nonce?: string;
}) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            retry: 1,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );

  // Once for the whole app: nothing the keyboard does is animated.
  useEffect(trackInputModality, []);
  useEffect(followTheme, []);

  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      // Not the default "theme" key: `react-theme-switch-animation` writes
      // `localStorage.theme` itself on every switch, which would overwrite the
      // provider's record — losing a "system" preference in particular.
      storageKey="balancia-theme"
      nonce={nonce}
    >
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </ThemeProvider>
  );
}
