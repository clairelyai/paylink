// Deterministic natural-language parser for the PayLink agent endpoint.
// Turns sentences like:
//   "pay Alice 50 USDC for design work"
//   "send 25.5 tUSD8 to 0x1234... for invoice #12"
//   "pay bob 10 usd"
// into a structured invoice { payee, payeeName, amount, currency, memo }.
// No LLM and no network calls: pure regex + a small amount dictionary, so
// the agent endpoint works offline and its behaviour is fully predictable.
// Anything it cannot parse is reported in `errors` instead of guessed.

const ADDRESS_RE = /0x[a-fA-F0-9]{40}/;
const AMOUNT_RE = /(\d+(?:\.\d{1,6})?)\s*(tusd8|usdc|usd8|usd|usdt)?\b/i;

// Words that are instructions, not names.
const STOPWORDS = new Set([
  "pay", "send", "transfer", "give", "please", "to", "for", "the", "a", "an",
  "usdc", "tusd8", "usd8", "usd", "usdt", "dollars", "dollar", "invoice",
  "payment", "please",
]);

/**
 * Parse natural-language payment text.
 * @param {string} text
 * @returns {{ payee: string|null, payeeName: string|null, amount: string|null,
 *   amountUnits: string|null, currency: string|null, memo: string|null,
 *   confidence: "high"|"medium"|"low", errors: string[] }}
 * amount is a decimal string in tUSD8 units; amountUnits is the 6-decimal
 * integer string the contract expects.
 */
export function parsePaymentText(text) {
  const errors = [];
  const out = {
    payee: null,
    payeeName: null,
    amount: null,
    amountUnits: null,
    currency: null,
    memo: null,
    confidence: "low",
    errors,
  };
  if (!text || typeof text !== "string" || !text.trim()) {
    errors.push("empty text");
    return out;
  }
  const raw = text.trim();

  // 1. Amount + currency
  const amountMatch = raw.match(AMOUNT_RE);
  if (amountMatch) {
    const amountStr = amountMatch[1];
    const amountNum = Number(amountStr);
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      errors.push(`invalid amount: ${amountStr}`);
    } else if (amountNum > 1_000_000) {
      errors.push(`amount too large: ${amountStr}`);
    } else {
      out.amount = amountStr;
      out.amountUnits = BigInt(Math.round(amountNum * 1e6)).toString();
      const cur = (amountMatch[2] || "tUSD8").toLowerCase();
      out.currency = cur === "usdc" || cur === "usdt" || cur === "usd" ? "tUSD8" : "tUSD8";
      if (cur === "usdc" || cur === "usdt" || cur === "usd") {
        // Treated as tUSD8 (the only stablecoin on Aevum testnet); note it.
        out.currencyNote = `${amountMatch[2]} interpreted as tUSD8 on Aevum testnet`;
      }
    }
  } else {
    errors.push("no amount found (e.g. '50 USDC')");
  }

  // 2. Payee: explicit address wins; otherwise a name after pay/send/to.
  const addrMatch = raw.match(ADDRESS_RE);
  if (addrMatch) {
    out.payee = addrMatch[0];
  } else {
    const nameMatch = raw.match(/(?:pay|send|transfer|give|to)\s+([A-Za-z][A-Za-z0-9-]{2,31})\b/i);
    if (nameMatch) {
      const name = nameMatch[1].toLowerCase();
      if (!STOPWORDS.has(name)) {
        out.payeeName = name;
      }
    }
    if (!out.payeeName) {
      errors.push("no payee found (an address like 0x... or a registered name like 'alice')");
    }
  }

  // 3. Memo: text after "for", else the remaining words minus instruction words.
  const forMatch = raw.match(/\bfor\s+(.+)$/i);
  if (forMatch) {
    out.memo = forMatch[1].trim().slice(0, 200);
  } else {
    const words = raw
      .split(/\s+/)
      .filter((w) => !STOPWORDS.has(w.toLowerCase()))
      .filter((w) => !/^\d+(\.\d+)?$/.test(w))
      .filter((w) => !ADDRESS_RE.test(w));
    if (words.length > 0) out.memo = words.join(" ").slice(0, 200);
  }

  out.confidence =
    out.amount && (out.payee || out.payeeName)
      ? out.payee
        ? "high"
        : "medium" // name still needs on-chain resolution
      : "low";
  return out;
}
