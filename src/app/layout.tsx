import type { Metadata, Viewport } from "next";
import { Instrument_Sans, Instrument_Serif } from "next/font/google";
import localFont from "next/font/local";
import { NextIntlClientProvider } from "next-intl";
import { headers } from "next/headers";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { clientMessages } from "@/i18n/client-messages";
import { FormatPreferencesProvider } from "@/i18n/format-context";
import {
  resolveAccentColor,
  resolveFormatPreferences,
  resolveSurfacePreferences,
} from "@/i18n/preferences";
import { CurrencyFavoritesProvider } from "@/components/money/currency-favorites";
import { resolveCurrencyFavorites } from "@/modules/currencies/preferences";
import { accentTokens } from "@/modules/profile/accent";
import { surfaceAttributes, themeColorFor } from "@/modules/profile/surface";
import { getEnv } from "@/lib/env";
import { Toaster } from "@/components/ui/sonner";
import { Providers } from "@/components/providers";
import { REVEAL_AT_ONCE } from "@/components/layout/reveal-at-once";
import { SwipeBack } from "@/components/motion/swipe-back";
import "./globals.css";

/** Interface, headings and amounts. */
const instrumentSans = Instrument_Sans({
  subsets: ["latin"],
  variable: "--font-instrument-sans",
  display: "swap",
});

/**
 * Keys, tokens, addresses — a handful of settings screens and a few labels.
 *
 * The file is geist's own, declared here rather than imported ready-made from
 * `geist/font/mono` for one line: `preload: false`. That module preloads, and
 * from the root layout it put 70 KB, the largest font by far, ahead of every
 * page's own text on a first visit, on pages with not one glyph in it. Unasked
 * for, the browser fetches it where something is actually drawn in it.
 */
const geistMono = localFont({
  src: "../../node_modules/geist/dist/fonts/geist-mono/GeistMono-Variable.woff2",
  variable: "--font-geist-mono",
  weight: "100 900",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  fallback: [
    "ui-monospace",
    "SFMono-Regular",
    "Menlo",
    "Consolas",
    "monospace",
  ],
});

/** Editorial voice — marketing surfaces only, never inside the product. */
const instrumentSerif = Instrument_Serif({
  subsets: ["latin"],
  weight: "400",
  variable: "--font-instrument-serif",
  display: "swap",
});

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("meta");
  const env = getEnv();
  return {
    metadataBase: new URL(env.appOrigin),
    title: {
      default: "Balancia",
      template: "%s · Balancia",
    },
    description: t("description"),
    applicationName: "Balancia",
    manifest: "/manifest.webmanifest",
    robots: {
      index: false,
      follow: false,
      noarchive: true,
    },
    appleWebApp: {
      capable: true,
      statusBarStyle: "default",
      title: "Balancia",
    },
  };
}

/**
 * The browser chrome is tinted with the page's own ground, so at night it
 * follows the surface the reader chose: near-black rather than plum. The
 * light ground is not a choice, so it is a constant. Which of the two
 * applies is the system's call until the page is running. The theme chosen in
 * Balancia is only known in the browser, where `followTheme` takes over.
 */
export async function generateViewport(): Promise<Viewport> {
  const surfaces = await resolveSurfacePreferences();
  return {
    themeColor: [
      {
        media: "(prefers-color-scheme: light)",
        color: themeColorFor("cream"),
      },
      {
        media: "(prefers-color-scheme: dark)",
        color: themeColorFor(surfaces.dark),
      },
    ],
    width: "device-width",
    initialScale: 1,
    viewportFit: "cover",
  };
}

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // Resolved from the locale cookie, falling back to Accept-Language.
  const locale = await getLocale();
  // Dates and numbers are written the way this reader writes them, which is a
  // separate choice from the language above.
  const formats = await resolveFormatPreferences();
  // Starred currencies, for every picker below. One value per reader, so it is
  // resolved here rather than in each of the seven forms that opens one.
  const favorites = await resolveCurrencyFavorites();
  // The accent, painted onto the root element in the server's own HTML. An
  // inline declaration outranks both `:root` and `.dark`, so the six tokens
  // it sets are the ones every accent in the app reads.
  const accent = await resolveAccentColor();
  // The dark surface, as an attribute on the same element, where the override
  // block in globals.css looks for it.
  const surfaces = await resolveSurfacePreferences();
  // The theme provider's pre-paint script and the one below run before anything
  // is drawn, and under the strict CSP they need the nonce.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  // Only what Client Components ask for, and only what more than one part of
  // the app asks for — each area adds its own. See `client-messages.ts`.
  const messages = clientMessages(await getMessages());

  return (
    <html
      lang={locale}
      // The theme provider's pre-paint script sets `class` and `style` on this
      // element before React hydrates — a mismatch by construction.
      suppressHydrationWarning
      className={`${instrumentSans.variable} ${instrumentSerif.variable} ${geistMono.variable} h-full antialiased`}
      style={accentTokens(accent)}
      {...surfaceAttributes(surfaces)}
    >
      <body className="flex min-h-full flex-col">
        {/* Ahead of anything that streams, which is what it is for. */}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: REVEAL_AT_ONCE }}
        />
        {/* No service worker here: registering one downloads the app into its
            precache, which the homepage and a join link have no business
            doing. The app's own shells register it — see `SerwistRegister`. */}
        {/* Locale is inherited from the server render, and the messages are
            the root's list: Client Components below call useTranslations
            without prop drilling, for what `client-messages.ts` sends them. */}
        <NextIntlClientProvider messages={messages}>
          {/* Only what the browser needs: the resolved number locale is
              derived from these, so sending it too would be sending the same
              choice twice. */}
          <FormatPreferencesProvider
            value={{
              dateFormat: formats.dateFormat,
              numberFormat: formats.numberFormat,
              formatLocale: formats.formatLocale,
              timeZone: formats.timeZone,
            }}
          >
            <CurrencyFavoritesProvider
              initial={favorites.favorites}
              persist={favorites.persist}
            >
              <Providers nonce={nonce}>{children}</Providers>
            </CurrencyFavoritesProvider>
            {/* Above every shell, not inside one: the gesture counts how many
                of our own screens are behind this one, and moving between a
                group and the home screen swaps one shell for the other.
                Mounted in there, it would forget its way back on the way in. */}
            <SwipeBack />
            <Toaster />
          </FormatPreferencesProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
