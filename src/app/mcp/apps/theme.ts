import "server-only";
import { TONE } from "@/components/money/balance-tone";
import { GROUP_ICON_COLORS } from "@/modules/groups/icons";
import { accentTokens, DEFAULT_ACCENT } from "@/modules/profile/accent";
import en from "../../../../messages/en.json";

/**
 * How the views look: Balancia's own tokens, in a page that has no Tailwind,
 * no `globals.css` and no network.
 *
 * A view is a sandboxed document a host draws inside its own conversation. It
 * cannot load the app's stylesheet — the specification's default policy
 * refuses every origin, this one's included, and a view that asked for this
 * instance's address would be asking every host to let it call home — so the
 * values it needs are written here, as the literals `globals.css` declares.
 * `views.test.ts` reads `globals.css` and holds every one of them to it, so a
 * colour changed there and not here fails the build rather than drifting.
 *
 * The money colours are the app's, unchanged, and not derived from anything
 * (`AGENTS.md`): green owed, red owes, amber paid. The accent is the default
 * one — a view cannot know the reader's choice, and asking would be a request
 * for account data no tool returns — taken from `accentTokens`, so it is plum
 * because the app's default is plum, and paints only the "you" pill and the
 * button, never a figure.
 *
 * Instrument Sans is named first and never fetched. The app self-hosts it
 * through `next/font`, which writes it into the build rather than the source
 * tree, and embedding it here would turn a few kilobytes into sixty. A reader
 * who has the face installed sees it; everybody else gets the system stack the
 * design system falls back to.
 */

type Tokens = Readonly<Record<string, string>>;

const plum = accentTokens(DEFAULT_ACCENT);

/** `:root` in `globals.css`, the tokens a view uses. */
export const LIGHT: Tokens = {
  background: "oklch(0.977 0.007 85)",
  foreground: "oklch(0.226 0.072 319)",
  card: "oklch(1 0 0)",
  muted: "oklch(0.937 0.016 82)",
  "muted-foreground": "oklch(0.5 0.03 319)",
  border: "oklch(0.9 0.012 82)",
  input: "oklch(0.88 0.016 82)",
  positive: "oklch(0.654 0.13 167)",
  "positive-ink": "oklch(0.496 0.13 167)",
  negative: "oklch(0.6 0.2 25)",
  "negative-ink": "oklch(0.53 0.2 25)",
  "neutral-balance": "oklch(0.62 0.035 319)",
  "neutral-balance-ink": "oklch(0.525 0.035 319)",
  payer: "oklch(0.72 0.145 70)",
  "payer-foreground": "oklch(0.226 0.072 319)",
  "payer-ink": "oklch(0.534 0.145 70)",
  "group-accent-coral": "oklch(0.577 0.183 30)",
  "group-accent-emerald": "oklch(0.52 0.11 167)",
  "group-accent-amber": "oklch(0.55 0.11 70)",
  "group-accent-plum": "oklch(0.47 0.085 319)",
  "group-accent-blue": "oklch(0.51 0.14 250)",
};

/** `.dark` in `globals.css`. */
export const DARK: Tokens = {
  background: "oklch(0.226 0.072 319)",
  foreground: "oklch(0.977 0.007 85)",
  card: "oklch(0.27 0.068 319)",
  muted: "oklch(0.3 0.05 319)",
  "muted-foreground": "oklch(0.72 0.035 319)",
  border: "oklch(1 0 0 / 12%)",
  input: "oklch(1 0 0 / 16%)",
  positive: "oklch(0.75 0.13 167)",
  "positive-ink": "oklch(0.75 0.13 167)",
  negative: "oklch(0.72 0.18 25)",
  "negative-ink": "oklch(0.735 0.162 25)",
  "neutral-balance": "oklch(0.7 0.03 319)",
  "neutral-balance-ink": "oklch(0.7 0.03 319)",
  payer: "oklch(0.82 0.14 78)",
  "payer-foreground": "oklch(0.226 0.072 319)",
  "payer-ink": "oklch(0.82 0.14 78)",
  "group-accent-coral": "oklch(0.712 0.168 30)",
  "group-accent-emerald": "oklch(0.75 0.13 167)",
  "group-accent-amber": "oklch(0.78 0.13 70)",
  "group-accent-plum": "oklch(0.71 0.048 319)",
  "group-accent-blue": "oklch(0.68 0.12 250)",
};

/** `:root:not(.dark)` under `prefers-contrast: more`. */
export const LIGHT_MORE: Tokens = {
  "muted-foreground": "oklch(0.4 0.035 319)",
  border: "oklch(0.62 0.02 82)",
  input: "oklch(0.58 0.02 82)",
  "positive-ink": "oklch(0.409 0.084 167)",
  "negative-ink": "oklch(0.425 0.172 25)",
  "payer-ink": "oklch(0.43 0.093 70)",
  "neutral-balance-ink": "oklch(0.42 0.035 319)",
};

/** `:root.dark` under `prefers-contrast: more`. */
export const DARK_MORE: Tokens = {
  "muted-foreground": "oklch(0.84 0.03 319)",
  border: "oklch(1 0 0 / 38%)",
  input: "oklch(1 0 0 / 42%)",
  "positive-ink": "oklch(0.83 0.13 167)",
  "negative-ink": "oklch(0.85 0.08 25)",
  "payer-ink": "oklch(0.87 0.118 78)",
  "neutral-balance-ink": "oklch(0.84 0.03 319)",
};

/** The accent's own variables, as the app paints them on `<html>`. */
const ACCENT = {
  light: {
    primary: plum["--primary"]!,
    "primary-foreground": plum["--primary-foreground"]!,
    "primary-ink": plum["--accent-ink-light"]!,
  },
  dark: {
    primary: plum["--primary"]!,
    "primary-foreground": plum["--primary-foreground"]!,
    "primary-ink": plum["--accent-ink-dark"]!,
  },
  lightMore: { "primary-ink": plum["--accent-ink-more-light"]! },
  darkMore: { "primary-ink": plum["--accent-ink-more-dark"]! },
};

/**
 * The words and signs a balance is written with, from where the app keeps
 * them: the sign from `TONE`, the word from the `money` messages it names.
 * English, because everything else this server says is.
 */
export const BALANCE_WORDS = {
  positive: {
    sign: TONE.positive.sign,
    word: en.money[TONE.positive.labelKey],
  },
  negative: {
    sign: TONE.negative.sign,
    word: en.money[TONE.negative.labelKey],
  },
  neutral: { word: en.money.settledUpBadge },
} as const;

/**
 * The type scale, desk and phone (`design-system/…/typography.html`): every
 * step a point larger where the reader holds the screen at reading distance.
 * The app keys that on the window being narrower than `md`; a view's window is
 * the host's frame, narrower than that on a desk too, so here it is keyed on
 * the pointer being a finger instead.
 */
const DESK_SCALE = {
  "2xs": "0.6875rem",
  xs: "0.75rem",
  sm: "0.875rem",
  base: "1rem",
  lg: "1.125rem",
  xl: "1.25rem",
  "2xl": "1.5rem",
};
const PHONE_SCALE = {
  "2xs": "0.75rem",
  xs: "0.8125rem",
  sm: "0.9375rem",
  base: "1.0625rem",
  lg: "1.1875rem",
  xl: "1.3125rem",
  "2xl": "1.5625rem",
};

function scale(sizes: Record<string, string>): string {
  return Object.entries(sizes)
    .map(([step, size]) => `--text-${step}:${size}`)
    .join(";");
}

/** Each token once, as `light-dark()`: the theme is the `color-scheme`. */
function pairs(light: Tokens, dark: Tokens): string {
  return Object.entries(light)
    .map(([name, value]) => `--${name}:light-dark(${value},${dark[name]})`)
    .join(";");
}

/**
 * The theme follows the host when it says one (`data-theme`, set by the
 * bridge from the host context) and the reader's system when it does not:
 * `color-scheme` decides which half of every `light-dark()` is used.
 */
const THEMES = [
  `:root{color-scheme:light dark;${pairs(LIGHT, DARK)};${pairs(ACCENT.light, ACCENT.dark)};${scale(DESK_SCALE)}}`,
  `:root[data-theme=light]{color-scheme:light}`,
  `:root[data-theme=dark]{color-scheme:dark}`,
  `@media (prefers-contrast:more){:root{${pairs(LIGHT_MORE, DARK_MORE)};${pairs(ACCENT.lightMore, ACCENT.darkMore)}}}`,
  `@media (pointer:coarse){:root{${scale(PHONE_SCALE)}}}`,
].join("");

/**
 * What both views share: the page, a list row, a figure, a pill, a button.
 * Class names are short and fixed; nothing in this sheet is built from data.
 */
const BASE = [
  `*{box-sizing:border-box}`,
  `body{margin:0;background:var(--card);color:var(--foreground);font-family:"Instrument Sans",ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-size:var(--text-sm);line-height:1.45;-webkit-font-smoothing:antialiased;font-variant-numeric:tabular-nums lining-nums}`,
  `main{padding:1rem;display:flex;flex-direction:column;gap:1rem;max-width:40rem}`,
  `h1{margin:0;font-size:var(--text-lg);font-weight:600;letter-spacing:-0.01em;overflow-wrap:anywhere}`,
  `h2{margin:0 0 .375rem;font-size:var(--text-sm);font-weight:500}`,
  `p{margin:0}`,
  `.sub{color:var(--muted-foreground);font-size:var(--text-xs)}`,
  `ul{list-style:none;margin:0;padding:0;border-radius:1rem;box-shadow:0 0 0 1px var(--border);overflow:hidden}`,
  `li{display:flex;align-items:center;gap:.625rem;min-height:3rem;padding:.5rem .75rem}`,
  `li+li{border-top:1px solid var(--border)}`,
  `.who{flex:1;min-width:0;display:flex;align-items:center;gap:.375rem}`,
  `.name{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`,
  `.av{flex:none;display:grid;place-items:center;width:1.75rem;height:1.75rem;border-radius:50%;background:var(--muted);color:var(--muted-foreground);font-size:var(--text-2xs);font-weight:600}`,
  `.av.payer{background:var(--payer);color:var(--payer-foreground)}`,
  `.you{flex:none;border-radius:999px;padding:0 .4375rem;background:var(--primary);color:var(--primary-foreground);font-size:var(--text-2xs);font-weight:600;line-height:1.125rem}`,
  `.fig{flex:none;text-align:right;font-weight:600;display:flex;flex-direction:column;align-items:flex-end}`,
  `.word{font-size:var(--text-xs);font-weight:500}`,
  `.positive{color:var(--positive-ink)}`,
  `.negative{color:var(--negative-ink)}`,
  `.neutral{color:var(--neutral-balance-ink)}`,
  `.paid{color:var(--payer-ink)}`,
  `.line{min-width:0;overflow-wrap:anywhere}`,
  `.line .name{white-space:normal}`,
  `.total{display:flex;align-items:baseline;gap:.5rem;margin-top:.25rem}`,
  `.big{font-size:var(--text-xl);font-weight:600}`,
  `.empty{color:var(--muted-foreground);font-size:var(--text-sm)}`,
  `button{font:inherit;font-size:var(--text-sm);font-weight:500;height:2.25rem;padding:0 .875rem;border-radius:.625rem;border:1px solid var(--input);background:transparent;color:var(--foreground);cursor:pointer}`,
  `button:hover{background:var(--muted)}`,
  `button:focus-visible{outline:2px solid var(--primary-ink);outline-offset:2px}`,
  `button[disabled]{opacity:.5;cursor:default}`,
  `.row{display:flex;align-items:center;gap:.75rem;flex-wrap:wrap}`,
  `@media (prefers-reduced-motion:no-preference){button{transition:background-color 150ms ease}}`,
].join("");

export const VIEW_CSS = THEMES + BASE;

/**
 * The group's own icon colours, as the app's tile paints them: the glyph in
 * the colour, on a wash of it. Content, not chrome — like the app's, never on
 * a figure. One rule per name, so nothing here is built from data either.
 */
const GROUP_TILES = GROUP_ICON_COLORS.map(
  (color) =>
    `.tile.${color}{background:color-mix(in oklch,var(--group-accent-${color}) 20%,transparent);color:var(--group-accent-${color})}`,
).join("");

/**
 * The overview's cards: one per group, in a grid as wide as the frame
 * allows. The pill is the tone's word on the tone's wash — the badge the app
 * draws with `TONE[tone].tint` and `.ink` — and the figure under it the
 * tone's ink, never the accent.
 */
const CARDS = [
  `main.wide{max-width:56rem}`,
  `.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(15rem,1fr));gap:.75rem}`,
  `.card{min-width:0;display:flex;flex-direction:column;gap:.75rem;padding:.875rem;border-radius:1rem;box-shadow:0 0 0 1px var(--border)}`,
  `.head{display:flex;align-items:flex-start;gap:.625rem}`,
  `.tile{flex:none;display:grid;place-items:center;width:2.25rem;height:2.25rem;border-radius:.6875rem;background:var(--muted);color:var(--muted-foreground);font-size:var(--text-sm);font-weight:600}`,
  `.tile svg{width:1.125rem;height:1.125rem;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}`,
  GROUP_TILES,
  `.title{flex:1;min-width:0}`,
  `.gname{margin:0;font-size:var(--text-base);font-weight:600;letter-spacing:-0.01em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`,
  `.pill{flex:none;border-radius:999px;padding:.125rem .5rem;font-size:var(--text-xs);font-weight:600;white-space:nowrap;background:var(--muted);color:var(--muted-foreground)}`,
  `.pill.positive{background:color-mix(in oklch,var(--positive) 15%,transparent);color:var(--positive-ink)}`,
  `.pill.negative{background:color-mix(in oklch,var(--negative) 15%,transparent);color:var(--negative-ink)}`,
  `.amounts{display:flex;flex-direction:column;gap:.125rem}`,
  `.amount{display:flex;align-items:baseline;gap:.5rem;flex-wrap:wrap;font-size:var(--text-2xl);font-weight:600;letter-spacing:-0.02em;line-height:1.2}`,
  `.card ul{border-radius:0;box-shadow:none;overflow:visible;border-top:1px solid var(--border);padding-top:.375rem}`,
  `.card li{min-height:0;padding:.3125rem 0;gap:.5rem}`,
  `.card li+li{border-top:0}`,
  `.card .line{flex:1}`,
  `.card .fig{font-size:var(--text-sm)}`,
].join("");

/** The overview's sheet: the shared one, and its cards. */
export const OVERVIEW_CSS = VIEW_CSS + CARDS;
