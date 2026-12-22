/**
 * Deterministic money parsing for `ai-extract`. Pure, BigInt decimal scaling, no floats.
 * The bias is deliberate: anything doubtful returns null (no suggestion) rather than a guess.
 */

export type CurrencyCode = "USD" | "EUR" | "GBP";

export interface ParsedAmount {
  cents: number;
  currency: CurrencyCode;
}

const CURRENCY_BY_MARKER: Readonly<Record<string, CurrencyCode>> = {
  $: "USD",
  US$: "USD",
  USD: "USD",
  "€": "EUR",
  EUR: "EUR",
  "£": "GBP",
  GBP: "GBP",
};

const MULTIPLIER_BY_SCALE: Readonly<Record<string, bigint>> = {
  k: 1_000n,
  m: 1_000_000n,
  mm: 1_000_000n,
  mn: 1_000_000n,
  million: 1_000_000n,
  b: 1_000_000_000n,
  bn: 1_000_000_000n,
  billion: 1_000_000_000n,
};

const SPACE = "[ \\u00a0\\u202f]?";
const AMOUNT_PATTERN = new RegExp(
  "^(US\\$|\\$|€|£|USD|EUR|GBP)?" +
    SPACE +
    "(\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.(\\d+))?" +
    `(?:${SPACE}(million|billion|mm|mn|bn|k|m|b))?` +
    `(?:${SPACE}(USD|EUR|GBP|€|£))?$`,
  "i",
);

/** Parses exactly one complete amount with an explicit currency, or returns null. */
export function parseAmount(text: string): ParsedAmount | null {
  if (text.length > 64) return null;
  const match = AMOUNT_PATTERN.exec(text);
  if (!match) return null;
  const [, prefix, whole = "", fraction = "", scale, suffix] = match;

  const fromPrefix = prefix === undefined ? undefined : CURRENCY_BY_MARKER[prefix.toUpperCase()];
  const fromSuffix = suffix === undefined ? undefined : CURRENCY_BY_MARKER[suffix.toUpperCase()];
  if (fromPrefix !== undefined && fromSuffix !== undefined && fromPrefix !== fromSuffix) return null;
  const currency = fromPrefix ?? fromSuffix;
  if (currency === undefined) return null;

  // "1,250 million" is 1.25 million or 1.25 billion depending on who wrote it.
  if (scale !== undefined && /^\d{1,3},\d{3}$/.test(whole)) return null;
  // "1.500" may be fifteen hundred in European notation.
  if (scale === undefined && fraction.length > 2) return null;
  if (currency === "EUR" && fraction.length === 3) return null;

  const multiplier = scale === undefined ? 1n : MULTIPLIER_BY_SCALE[scale.toLowerCase()];
  if (multiplier === undefined) return null;
  const scaled = BigInt(whole.replace(/,/g, "") + fraction) * multiplier * 100n;
  const divisor = 10n ** BigInt(fraction.length);
  if (scaled % divisor !== 0n) return null;
  const cents = scaled / divisor;
  if (cents <= 0n || cents > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return { cents: Number(cents), currency };
}

// ---- Context: does the sentence around the match support exactly this amount? --------------

/** A scale or unit word right after the match means the match was cut short (or is not money). */
const TRAILING_UNIT = new RegExp(
  "^[\\s\\-‐‑]*(?:(?:k|m|mm|mn|mio|mln|b|bn|bln|t|tn|grand|lac)(?![\\p{L}\\p{N}])" +
    "|(?:mil|bil|tril|thousand|hundred|crore|lakh)\\p{L}*|%|percent|per\\s+cent|pct|bps|and\\s+a\\s+(?:half|quarter))",
  "iu",
);
const CONNECTOR = "(?:-|‐|‑|‒|–|—|−|~|\\+|&|\\/|\\.{2,}|(?:to|or|and|through|thru|till|until|up\\s+to)\\b)";
const HEDGE = "(?:\\s*(?:as\\s+much\\s+as|up\\s+to))?";
const TRAILING_RANGE = new RegExp(`^\\s*${CONNECTOR}${HEDGE}\\s*(?:US\\$|\\p{Sc}|USD|EUR|GBP|\\.?\\d)`, "iu");
/** Spelled-out bounds: "between twenty and $25 million". */
const TENS = "ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred";
const UNITS = "one|two|three|four|five|six|seven|eight|nine";
const TRAILING_SPELLED_RANGE = new RegExp(`^\\s*${CONNECTOR}${HEDGE}\\s*(?:${TENS})\\b`, "i");
const LEADING_RANGE = new RegExp(
  `(?:(?:\\d\\s?(?:k|m|mm|mn|b|bn)?|million|billion|thousand|\\b(?:${TENS}|${UNITS}))\\)?\\s*${CONNECTOR}${HEDGE}` +
    "|\\bbetween(?:\\b[^.]{0,40}\\band)?|\\bminus|\\bnegative)\\s*$",
  "i",
);
/** A dash glued to the amount is a minus sign; a spaced one is punctuation or a bullet. */
const LEADING_MINUS = /(?:-|‐|‑|‒|–|−)$/;

/** Any scale word left in the sentence once the amount itself is taken out. */
const OTHER_SCALE = new RegExp(
  "(?<![\\p{L}'’.])(?:thousands?|millions?|billions?|trillions?|milliards?|mill?|mio|mils|mln|mms|mm|mn|bn|bln|tn|trn|mrd|mds|tsd|lakhs?|crores?|hundred)(?!\\p{L})" +
    "|\\d\\s?[kmb](?![\\p{L}\\p{N}])|(?<![\\p{L}\\p{N}'’.])[kmb](?![\\p{L}\\p{N}.'’])|(?<!\\d)000(?!\\d)|\\^|×|\\bx\\s*10(?!\\d)",
  "iu",
);
/** Any other money figure in the sentence: we cannot tell which one is the commitment. */
const OTHER_FIGURE = /\p{Sc}\s*\.?\d|\b(?:USD|EUR|GBP)\s*\.?\d|\d\s*(?:USD|EUR|GBP)\b/iu;

const CURRENCY_BY_SYMBOL: Readonly<Record<string, CurrencyCode>> = { $: "USD", "€": "EUR", "£": "GBP" };
const CURRENCY_CODES: ReadonlySet<string> = new Set([
  ...Intl.supportedValuesOf("currency"),
  "CDN",
  "AUS",
  "NTD",
  "RMB",
]);
/** Distinctive enough to reject in any letter case. */
const FOREIGN_NAMES = new RegExp(
  "\\b(?:cad|cdn|aud|aus|nzd|hkd|sgd|twd|ntd|jpy|chf|cny|cnh|rmb|inr|sek|nok|dkk|brl|mxn|zar|krw|aed|sar" +
    "|canadian|australian|new\\s+zealand|hong\\s+kong|singapore(?:an)?|taiwan(?:ese)?|japanese|chinese|indian" +
    "|korean|mexican|brazilian|swiss|swedish|norwegian|danish|yen|yuan|renminbi|francs?|pesos?|rupees?" +
    "|kron(?:a|e|er|or)|canada|australia|mexico|jamaican?|aussie|kiwi|japan|china|india|brazil|korea|switzerland" +
    "|sweden|norway|denmark|rand|dirhams?|riyals?|shekels?|baht|ringgit|rupiah|zloty|forints?|lira)\\b",
  "i",
);
const NAMED_CURRENCIES: readonly (readonly [RegExp, CurrencyCode])[] = [
  [/\b(?:usd|dollars?)\b/i, "USD"],
  [/\b(?:eur|euros?)\b/i, "EUR"],
  [/\b(?:gbp|pounds?|sterling)\b/i, "GBP"],
];

/** The only words that may precede "dollars"; anything else names some other dollar. */
const US_DOLLAR_LEADS: ReadonlySet<string> = new Set(
  "us u.s. american million billion thousand m mm mn bn in of the".split(" "),
);
/** Short capitalised words that are ordinary English before "$"; others may be a prefix ("NT $"). */
const ORDINARY_BEFORE_DOLLAR: ReadonlySet<string> = new Set("US A An The Our For Of At To In On We Up And".split(" "));

function mentionsOtherCurrency(sentence: string, currency: CurrencyCode): boolean {
  for (const [symbol] of sentence.matchAll(/\p{Sc}/gu)) {
    if (CURRENCY_BY_SYMBOL[symbol] !== currency) return true;
  }
  // "C$", "HK$", "R$", "C $".
  for (const [letters] of sentence.matchAll(/\p{L}+(?=\$)/gu)) if (letters !== "US") return true;
  // "NT $", "Can $", "Mex $", "R $".
  for (const [, word = ""] of sentence.matchAll(/(?<![\p{L}'’.])(\p{Lu}\p{L}{0,2})\s*\$/gu)) {
    if (!ORDINARY_BEFORE_DOLLAR.has(word)) return true;
  }
  for (const [, word = ""] of sentence.matchAll(/([^\s(),]+)[\s(]+dollars?\b/gi)) {
    if (!US_DOLLAR_LEADS.has(word.toLowerCase())) return true;
  }
  for (const [word] of sentence.matchAll(/(?<!\p{L})[A-Z]{3}(?!\p{L})/gu)) {
    if (word !== currency && CURRENCY_CODES.has(word)) return true;
  }
  if (FOREIGN_NAMES.test(sentence)) return true;
  return NAMED_CURRENCIES.some(([pattern, named]) => named !== currency && pattern.test(sentence));
}

/** Is the match at `before|matched|after` a whole amount rather than part of a longer one? */
function isWholeAmount(before: string, matched: string, after: string): boolean {
  // Glued to a longer token on the left: "C$25", "125 million USD", "12.5 million".
  if (/[\p{L}\p{N}\p{Sc}]$/u.test(before)) {
    if (!(matched.startsWith("$") && /(?:^|[^\p{L}\p{N}])US$/u.test(before))) return false;
  }
  if (/\d[.,'’]$/.test(before)) return false;
  if (/^\d/.test(matched) && /(?:\d[\s'’]|\p{Sc}\s*|\b(?:USD|EUR|GBP)\s+)$/iu.test(before)) return false;
  if (LEADING_MINUS.test(before) || LEADING_RANGE.test(before)) return false;

  // Cut short on the right: "$2" of "$25", "$25" of "$25,000", "25 000 000".
  if (/^[\p{L}\p{N}]/u.test(after) || /^(?:[.,'’]|\s+)\d/.test(after)) return false;
  return !TRAILING_UNIT.test(after) && !TRAILING_RANGE.test(after) && !TRAILING_SPELLED_RANGE.test(after);
}

/** Folds look-alikes and drops invisible and markdown emphasis characters before checking. */
function normalise(text: string): string {
  return text.normalize("NFKC").replace(/[\p{Cf}*_`]/gu, "");
}

/** 100,000 currency units. */
const MIN_UNSCALED_CENTS = 10_000_000;

/**
 * Parses `amountText` and checks it against `sentence`, which must be the full enclosing
 * sentence from the source (see evidence.ts), not the model's own quote. Null when in doubt.
 */
export function parseQuotedAmount(sentence: string, amountText: string): ParsedAmount | null {
  const parsed = parseAmount(amountText);
  if (parsed === null || sentence.includes("~~")) return null;
  // "USD 25,000" with no scale word is more likely a table in thousands than an LP commitment.
  const scaled = /(?:million|billion|mm|mn|bn|k|m|b)(?:\s?(?:USD|EUR|GBP|€|£))?$/i.test(amountText);
  if (!scaled && parsed.cents < MIN_UNSCALED_CENTS) return null;
  const text = normalise(sentence);
  const amount = normalise(amountText);
  const parts = text.split(amount);
  if (parts.length < 2) return null;
  let start = 0;
  for (const part of parts.slice(0, -1)) {
    start += part.length;
    const end = start + amount.length;
    if (!isWholeAmount(text.slice(0, start), amount, text.slice(end))) return null;
    start = end;
  }
  const rest = parts.join(" § ");
  if (mentionsOtherCurrency(text, parsed.currency)) return null;
  return OTHER_SCALE.test(rest) || OTHER_FIGURE.test(rest) ? null : parsed;
}
