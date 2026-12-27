/**
 * `Intl` formatters, made once and kept.
 *
 * Making one costs some twenty times what using it does, and a list formats
 * every row's date and amounts each time it is drawn. The transactions screen
 * also reads every date to answer a search, so the first letter typed over a
 * few hundred rows spent most of its time making the same formatter again.
 *
 * A formatter has no state to share by accident: the same locale and options
 * always give the same one. What varies is how many there are. This runs on
 * the server too, for every reader's language, zone and currencies, so the set
 * has an end. A reader uses a handful, and starting over costs one drawing.
 */
const LIMIT = 500;

function kept<Options, Formatter>(
  make: (locale: string | undefined, options: Options) => Formatter,
): (locale: string | undefined, options: Options) => Formatter {
  const made = new Map<string, Formatter>();
  return (locale, options) => {
    const key = `${locale ?? ""} ${JSON.stringify(options)}`;
    const known = made.get(key);
    if (known) return known;
    const formatter = make(locale, options);
    if (made.size >= LIMIT) made.clear();
    made.set(key, formatter);
    return formatter;
  };
}

/** `new Intl.DateTimeFormat(locale, options)`, or the one already made. */
export const dateTimeFormat = kept(
  (locale, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, options),
);

/** `new Intl.NumberFormat(locale, options)`, or the one already made. */
export const numberFormat = kept(
  (locale, options: Intl.NumberFormatOptions) =>
    new Intl.NumberFormat(locale, options),
);
