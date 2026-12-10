/**
 * How the chat reads "this property", "it" and "here". One vocabulary, used by the rules that read
 * alerts (searchInterpreter), the rules that answer questions about a listing (chatProperty) and the
 * alert flow itself (priceAlerts), so they can't disagree about which words point at the open listing.
 */

/** Words for a rental, as in "this property", "the apartment", "that one". */
export const LISTING_NOUNS = 'place|property|listing|apartment|apt|unit|room|studio|house|home|flat|rental|sublease|sublet|building|condo|spot|space|lease|one|post|ad';

/**
 * A whole phrase that points at the listing on screen rather than naming one: "this property",
 * "the rent", "it", "here", "this place's price", "the one I'm looking at".
 */
const CURRENT_LISTING = new RegExp(String.raw`^(?:` + [
  String.raw`(?:the\s+)?(?:rent|price)(?:\s+(?:here|there|for\s+(?:it|this|that)))?`,
  String.raw`it|here|there|this|that`,
  String.raw`(?:this|that|the)\s+(?:${LISTING_NOUNS})(?:\s+here)?(?:'?s\s+(?:rent|price|asking\s+(?:rent|price)))?`,
  String.raw`(?:its|their)\s+(?:rent|price)`,
  String.raw`(?:the\s+)?(?:one|place|listing|apartment|property)?\s*(?:that\s+)?(?:i'?m|i\s+am)\s+(?:looking|viewing)\s+at`,
  String.raw`what\s+i'?m\s+(?:looking|viewing)\s+at`,
].join('|') + String.raw`)$`);

/** Whether a phrase the renter used for a listing points at the open one instead of naming another. */
export function isCurrentListingReference(reference: string): boolean {
  return CURRENT_LISTING.test(reference.toLowerCase().replace(/[‘’]/g, "'").replace(/[.,!?'"]+$/, '').replace(/\s+/g, ' ').trim());
}

/** Pronoun-like words in a whole message ("is it furnished?", "is this place pet friendly?"). */
export const POINTS_AT_LISTING = new RegExp(String.raw`\b(?:it|its|it's|this|that|these|those|they|them|the (?:${LISTING_NOUNS}))\b`);
