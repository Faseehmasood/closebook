/**
 * Widens the model's quote to the whole sentence(s) around it, so a clipped quote cannot drop a
 * negation ("we can no longer | commit $25 million"). Pure. When in doubt it does NOT split.
 */

/** Words whose trailing period does not end a sentence (compared lowercase). */
const ABBREVIATIONS: ReadonlySet<string> = new Set(
  (
    "mr mrs ms mx dr prof rev hon sen gov gen col capt lt sgt rep messrs jr sr snr st mt " +
    "inc ltd llc llp lp plc corp co cos pte pty gmbh ag sa nv bv cie bros assoc intl natl univ dept " +
    "approx appx ca circa no nos vs viz etc al et cf ibid resp incl excl exc encl attn re cc " +
    "sec sect bldg art para cl sch fig vol ref est max min mgmt amt ccy qtr fy yr yrs mo wk " +
    "mm mn bn mil mio mrd tsd ave blvd rd ste apt tel ext " +
    "jan feb mar apr jun jul aug sep sept oct nov dec mon tue tues wed thu thur thurs fri sat sun"
  ).split(" "),
);

const BLANK_LINE = /(?:\r\n|\n|\r(?!\n))(?:[^\S\r\n]*(?:\r\n|\n|\r(?!\n)))+/g;
/**
 * Terminator, closers, whitespace, then something that looks like the start of a sentence. A
 * three-letter capital word ("$5m. CAD") stays attached so a trailing currency is never cut off.
 */
const SENTENCE_END = /[.!?]["'”’)\]}»*_]*(?=\s+["'“‘([{«*_]*(?!\p{Lu}{3}(?!\p{L}))\p{Lu})/gu;

interface Cut {
  /** Exclusive end of the sentence before the cut. */
  end: number;
  /** Where the next sentence may start. */
  next: number;
}

const MONTH_AHEAD =
  /^\s+(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)(?!\p{L})/u;

/** A period that does not end a sentence: an abbreviation, an initial, or "31. December". */
function isSoftDot(body: string, dot: number): boolean {
  const head = body.slice(Math.max(0, dot - 24), dot);
  const token = /[\p{L}.]*$/u.exec(head)?.[0] ?? "";
  if (token === "") return /\d$/.test(head) && MONTH_AHEAD.test(body.slice(dot + 1, dot + 24));
  // "$5m." / "25bn.": a suffix glued to a number ends the sentence, it is not an abbreviation.
  if (/\d$/.test(head.slice(0, -token.length))) return false;
  // Dotted ("U.S", "L.P", "e.g", ".."), single initials, and the list above.
  return token.includes(".") || /^\p{L}$/u.test(token) || ABBREVIATIONS.has(token.toLowerCase());
}

/**
 * A blank line alone is NOT a sentence end ("we can no longer\n\ncommit"): the text before it
 * must end in a real terminator. Greetings and unpunctuated lists therefore stay attached.
 */
function endsSentence(body: string, before: number): boolean {
  let last = before - 1;
  while (last >= 0 && /\s/.test(body.charAt(last))) last -= 1;
  const tail = body.slice(Math.max(0, last - 15), last + 1);
  const match = /[.!?]["'”’)\]}»*_]*$/.exec(tail);
  if (match === null) return false;
  return !(match[0].startsWith(".") && isSoftDot(body, last + 1 - match[0].length));
}

function findCuts(body: string): Cut[] {
  const cuts: Cut[] = [];
  for (const match of body.matchAll(BLANK_LINE)) {
    const next = match.index + match[0].length;
    // Same guard as below: a following "CAD" stays with its amount.
    if (!endsSentence(body, match.index) || /^\s*\p{Lu}{3}(?!\p{L})/u.test(body.slice(next, next + 16))) continue;
    cuts.push({ end: match.index, next });
  }
  for (const match of body.matchAll(SENTENCE_END)) {
    if (match[0].startsWith(".") && isSoftDot(body, match.index)) continue;
    const end = match.index + match[0].length;
    cuts.push({ end, next: end });
  }
  return cuts.sort((a, b) => a.end - b.end);
}

/**
 * Returns the enclosing sentence(s) as an exact substring of `body`, or null when the quote is
 * absent, its occurrences sit in different sentences, or the result exceeds `maxCodePoints`.
 * `quote` must already be trimmed. One pass: occurrences and cuts are both in order.
 */
export function expandQuote(body: string, quote: string, maxCodePoints: number): string | null {
  if (quote === "") return null;
  const cuts = findCuts(body);
  let sentence: string | undefined;
  let start = 0;
  let previous = "";
  let opening = 0;
  let closing = 0;
  for (let at = body.indexOf(quote); at !== -1; at = body.indexOf(quote, at + 1)) {
    for (let cut = cuts[opening]; cut !== undefined && cut.next <= at; cut = cuts[++opening]) start = cut.next;
    while ((cuts[closing]?.end ?? Infinity) < at + quote.length) closing += 1;
    const end = cuts[closing]?.end ?? body.length;
    const span = `${start}:${end}`;
    if (span === previous) continue;
    previous = span;
    const found = body.slice(start, end).trim();
    if (sentence !== undefined && found !== sentence) return null;
    sentence = found;
  }
  if (sentence === undefined) return null;
  return Array.from(sentence).length <= maxCodePoints ? sentence : null;
}
