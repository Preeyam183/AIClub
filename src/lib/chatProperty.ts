/**
 * Questions about a particular place ("does 66 Sicard allow pets?", "is the first one furnished?").
 * Answers come only from the listing's own fields, through the listing page's assistant where it
 * already answers well; anything the listing doesn't say is reported as unknown, never guessed.
 * Pure and local: nothing here is sent to a model.
 */
import type { Listing } from '../types';
import { answerQuestion, isSpatialQuestion } from './assistant';
import { money } from './listings';
import { listingName, normalizePlace } from './rentalSearch';
import { normalise } from './chatKnowledge';
import { POINTS_AT_LISTING } from './chatContext';
import { CAMPUSES, locate, walkMinutes } from './geo';

/** A listing fact someone can ask about. */
const FACT = /\b(?:pets?|dogs?|cats?|pet[- ]friendly|furnish(?:ed|ing)?|furniture|laundry|washer|dryer|parking|park|utilit(?:y|ies)|available|availability|move[- ]?in|lease|price|rent|cost|how much|per (?:bed|person|room)|split|fair|deal|overpriced|underpriced|worth|competitive|reasonabl[ey]|market rate|legit(?:imate)?|scam|trust(?:worthy)?|reliable|source|address|where|located|location|neighbou?rhood|campus|bus(?:es)?|shuttle|transit|walk(?:ing)?|far|distance|close|bed(?:room)?s|bath(?:room)?s|square f(?:ee|oo)t|sq ?ft|size|big|ac|a\/c|air[- ]condition(?:ing|ed)?|dishwasher|gym|elevator|balcony)\b/;
/** Facts specific enough that a question about them can only be about a place, even without naming one. */
const PLACE_ONLY_FACT = /\b(?:pets?|dogs?|cats?|pet[- ]friendly|furnished|laundry|washer|dryer|parking|utilit(?:y|ies)|move[- ]?in|bus(?:es)?|shuttle|how far|walking distance|dishwasher|elevator|balcony|air[- ]condition(?:ing|ed)?)\b/;
const QUESTION = /\?\s*$|^(?:is|isn't|does|doesn't|do|are|can|could|will|would|how|what|what's|where|when|which|tell me|any|has|have)\b/;
const POINTER = POINTS_AT_LISTING;
/** "My" listing, only when the question judges its price: "how do I change my listing's price?" is a how-to, not this. */
const MINE = /\bmy (?:own )?(?:listing|listed (?:place|apartment|room|property)|asking (?:rent|price)|rental listing|sublease)\b/;
const JUDGES_PRICE = /\b(?:competitive|reasonabl[ey]|overpriced|underpriced|too (?:high|low|much|expensive|cheap)|fair|market (?:rate|price)|worth|compare[ds]?)\b/;
const POINTER_ONE = /\b(?:the (?:first|second|third|last) one|this one|that one)\b/;
const ALERT_WORDS = /\b(?:alert|notify|notification|ping|heads up|let me know|email me|text me|tell me (?:if|when|whenever)|watch|keep an eye|drops?|goes? (?:down|under|below)|gets? cheaper|price changes?)\b/;
const NOT_A_PLACE = /\b(?:this|the) (?:site|app|website|platform|chat|bot|tool|search)\b|\brent ?check\b/;
const ORDINALS: Record<string, number> = { first: 0, '1st': 0, second: 1, '2nd': 1, third: 2, '3rd': 2, fourth: 3, '4th': 3, fifth: 4, '5th': 4, sixth: 5, '6th': 5, seventh: 6, '7th': 6, eighth: 7, '8th': 7 };

/** Index into the last results for "the first one", "#2", "number 3", "the last one". */
function ordinalIn(text: string, count: number): number | undefined {
  const word = text.match(/\b(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|sixth|6th|seventh|7th|eighth|8th)\b/)?.[1];
  if (word) return ORDINALS[word];
  const number = text.match(/(?:#|\bnumber |\bno\. ?|\b(?:option|result|listing) )([1-8])\b/)?.[1];
  if (number) return Number(number) - 1;
  if (/\bthe last (?:one|place|listing)\b/.test(text)) return count - 1;
  return undefined;
}

const streetOnly = (address: string) => normalizePlace(address.replace(/\s+(?:unit|apt|suite|#).*$/i, '').split(',')[0]);
const STREET_TYPE = /\s(?:st|ave|rd|ln|pl|dr|blvd|sq|ct)$/;

/** Published listings the message names by street address ("42 Maple", "42 Maple Street") or by name ("Skyline Tower"). */
export function listingsNamedIn(listings: Listing[], message: string): Listing[] {
  const padded = ` ${normalizePlace(message)} `;
  return listings.filter(listing => listing.status === 'published').filter(listing => {
    const street = streetOnly(listing.address);
    const streets = /^\d/.test(street) && street.includes(' ') ? [street, street.replace(STREET_TYPE, '')] : [];
    const title = normalizePlace(listing.title);
    const names = listing.source && title.length >= 6 && !/^\d/.test(title) ? [title, title.replace(/^the /, '')] : [];
    return [...streets, ...names].some(name => name.includes(' ') || name.length >= 6 ? padded.includes(` ${name} `) : false);
  });
}

export type PropertyTarget =
  | { kind: 'one'; listing: Listing }
  | { kind: 'choose'; listings: Listing[] }
  | { kind: 'which' }
  /** "Is my asking rent competitive?" from an account with no listing posted on RentCheck. */
  | { kind: 'none-owned' }
  /** "Are any of them pet friendly?": one amenity across the places just shown (none shown: `listings` is empty). */
  | { kind: 'across'; listings: Listing[]; feature: ListedFeature };

/** Listing features the chat can check across several places. `amenity` is the listing's own value. */
export interface ListedFeature { pattern: RegExp; amenity: string; phrase: string }
export const LISTED_FEATURES: ListedFeature[] = [
  { pattern: /\b(?:pets?|dogs?|cats?|pet[- ]friendly)\b/, amenity: 'Pet friendly', phrase: 'allow pets' },
  { pattern: /\bfurnished\b/, amenity: 'Furnished', phrase: 'are furnished' },
  { pattern: /\b(?:laundry|washer|dryer)\b/, amenity: 'In-unit laundry', phrase: 'have in-unit laundry' },
  { pattern: /\bparking\b/, amenity: 'Parking', phrase: 'have parking' },
  { pattern: /\butilit(?:y|ies)\b/, amenity: 'Utilities included', phrase: 'include utilities' },
  { pattern: /\b(?:ac|a\/c|air[- ]condition(?:ing|ed)?)\b/, amenity: 'Air conditioning', phrase: 'have air conditioning' },
  { pattern: /\bdishwasher\b/, amenity: 'Dishwasher', phrase: 'have a dishwasher' },
  { pattern: /\bgym\b/, amenity: 'Gym', phrase: 'have a gym' },
  { pattern: /\belevator\b/, amenity: 'Elevator', phrase: 'have an elevator' },
  { pattern: /\bbalcony\b/, amenity: 'Balcony', phrase: 'have a balcony' },
];
const ACROSS = /\b(?:are they|do they|any(?: of)? (?:them|these|those|ones?|places?|listings?|apartments?)|are there any|do any|does any|which (?:ones?|of them|of these|places?|listings?)|how many (?:of them|of these)|any (?:with|that))\b/;

/** The answer to "which of them allow pets?", from each listing's own amenities. */
export function answerAcross(listings: Listing[], feature: ListedFeature): string {
  if (!listings.length) return `I can’t filter a search by whether places ${feature.phrase}. Search by area, bedrooms and budget, then ask me which of the results ${feature.phrase}.`;
  const yes = listings.filter(listing => listing.amenities.includes(feature.amenity));
  const unknown = listings.filter(listing => listing.source && !yes.includes(listing)).length;
  const unknownNote = unknown ? ` ${unknown === 1 ? 'One is a listing' : `${unknown} are listings`} from another site, which RentCheck doesn’t have that detail for.` : '';
  if (!yes.length) return `None of the ${listings.length} places I just showed say they ${feature.phrase}.${unknownNote} Ask the owners to be sure.`;
  return `Of the ${listings.length} places I just showed, ${yes.length === 1 ? 'this one says it' : 'these say they'} ${feature.phrase}: ${yes.map(shortName).join('; ')}.${unknownNote}`;
}

/**
 * Whether a message is a question about a particular place, and which place: one named in it, one
 * picked from the last results ("the second one"), the one being discussed ("is it furnished?"), the
 * only one shown, or a choice to ask about. `searchCriteria` says the message also reads as a search
 * ("how much is a studio?"); without a named or pointed-to place, it then is one.
 */
export function propertyTarget(message: string, listings: Listing[], { shownIds = [], focusId, searchCriteria = false, ownedIds }: { shownIds?: string[]; focusId?: string; searchCriteria?: boolean; /** Listings the signed-in account posted, so "my listing" can be told from anyone else's. */ ownedIds?: string[] } = {}): PropertyTarget | null {
  const text = normalise(message);
  if (!FACT.test(text) || NOT_A_PLACE.test(text)) return null;
  const asking = QUESTION.test(text) || /\b(?:tell me (?:more )?about|more about|details (?:of|for|on))\b/.test(text);
  // Watching a price ("heads up if 66 Sicard gets cheaper") is an alert, for the alert flow and its interpreter.
  if (!asking || ALERT_WORDS.test(text)) return null;
  const named = listingsNamedIn(listings, message);
  if (named.length) {
    return named.length === 1 ? { kind: 'one', listing: named[0] } : { kind: 'choose', listings: named.slice(0, 5) };
  }
  if (MINE.test(text) && JUDGES_PRICE.test(text)) {
    // Only the account's own listings: the open page counts when it's theirs, otherwise their only one, otherwise they choose.
    const own = (ownedIds ?? []).map(id => listings.find(listing => listing.id === id)).filter((listing): listing is Listing => Boolean(listing));
    const open = own.find(listing => listing.id === focusId);
    if (open) return { kind: 'one', listing: open };
    if (own.length === 1) return { kind: 'one', listing: own[0] };
    return own.length ? { kind: 'choose', listings: own.slice(0, 5) } : { kind: 'none-owned' };
  }
  const shown = shownIds.map(id => listings.find(listing => listing.id === id)).filter((listing): listing is Listing => Boolean(listing));
  const index = ordinalIn(text, shown.length);
  if (index !== undefined && shown[index]) return { kind: 'one', listing: shown[index] };
  const feature = LISTED_FEATURES.find(item => item.pattern.test(text));
  if (feature && ACROSS.test(text) && !POINTER_ONE.test(text)) return shown.length === 1 ? { kind: 'one', listing: shown[0] } : { kind: 'across', listings: shown, feature };
  const pointing = POINTER.test(text);
  if (!pointing && searchCriteria) return null;
  if (!pointing && !PLACE_ONLY_FACT.test(text)) return null;
  const focus = focusId ? listings.find(listing => listing.id === focusId) : undefined;
  if (focus) return { kind: 'one', listing: focus };
  if (shown.length === 1) return { kind: 'one', listing: shown[0] };
  if (shown.length > 1) return { kind: 'choose', listings: shown.slice(0, 5) };
  return { kind: 'which' };
}

/** A listing's name without the town and postcode: "205 Easton Ave", "Skyline Tower". */
export const shortName = (listing: Listing) => listingName(listing).split(',')[0].trim();
const bedsLabel = (listing: Listing) => listing.beds < 0 ? 'room' : listing.beds === 0 ? 'studio' : `${listing.beds} bed`;

/** Labels for a choice between places: "205 Easton Ave · 2 bed · $2,100", numbered when two look the same. */
export function placeChoices(listings: Listing[]) {
  const used = new Map<string, number>();
  return listings.map(listing => {
    const name = shortName(listing);
    const base = `${name}${/\b(?:bed|bedroom|studio|room)s?\b/i.test(name) ? '' : ` · ${bedsLabel(listing)}`} · ${money(listing.price)}`;
    const count = (used.get(base) ?? 0) + 1;
    used.set(base, count);
    return { label: count > 1 ? `${base} (${count})` : base, id: listing.id };
  });
}

/** Which of the offered places a reply picks: its label, "the second one", or its address. */
export function pickPlace(message: string, listings: Listing[]): Listing | undefined {
  const choice = placeChoices(listings).find(option => normalise(option.label) === normalise(message));
  if (choice) return listings.find(listing => listing.id === choice.id);
  const index = ordinalIn(normalise(message), listings.length);
  if (index !== undefined) return listings[index];
  const named = listingsNamedIn(listings, message);
  return named.length === 1 ? named[0] : undefined;
}

const AMENITIES: { pattern: RegExp; amenity: string; yes: string; no: string }[] = [
  { pattern: /\b(?:ac|a\/c|air[- ]condition(?:ing|ed)?)\b/, amenity: 'Air conditioning', yes: 'Yes, air conditioning is listed.', no: 'Air conditioning isn’t listed.' },
  { pattern: /\bdishwasher\b/, amenity: 'Dishwasher', yes: 'Yes, a dishwasher is listed.', no: 'A dishwasher isn’t listed.' },
  { pattern: /\bgym\b/, amenity: 'Gym', yes: 'Yes, a gym is listed.', no: 'A gym isn’t listed.' },
  { pattern: /\belevator\b/, amenity: 'Elevator', yes: 'Yes, there’s an elevator.', no: 'An elevator isn’t listed.' },
  { pattern: /\bbalcony\b/, amenity: 'Balcony', yes: 'Yes, there’s a balcony.', no: 'A balcony isn’t listed.' },
];
/** Amenities the listing page's assistant answers; for imported listings they aren't collected at all. */
const ASSISTANT_AMENITY = /\b(?:pets?|dogs?|cats?|pet[- ]friendly|laundry|washer|dryer|parking|utilit(?:y|ies))\b/;

const dateText = (value: string) => new Date(`${value}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

/**
 * The answer to a question about one listing, from that listing's own data. When the data doesn't
 * cover it, the answer says so and says who to ask.
 */
const CAMPUS_NAMES: [RegExp, string][] = [[/\bcollege ave(?:nue)?\b/, 'College Avenue'], [/\bbusch\b/, 'Busch'], [/\blivingston\b/, 'Livingston'], [/\b(?:cook|douglass)\b/, 'Cook/Douglass']];

/**
 * "About a 6-minute walk to College Avenue": the listing page's estimate (straight-line distance from
 * the street address, allowing for streets), to the campus the question names or else the nearest.
 * Only for a listing placed by its street address; an area-level position is too rough to estimate.
 */
function campusWalk(listing: Listing, q: string): string | null {
  const at = locate({ id: listing.id, address: listing.address, area: listing.neighborhood || listing.city });
  if (!at || at.precision === 'area') return null;
  const named = CAMPUS_NAMES.find(([pattern]) => pattern.test(q))?.[1];
  const walks = CAMPUSES.map(campus => ({ name: campus.name, minutes: walkMinutes(at, campus.at) })).sort((a, b) => a.minutes - b.minutes);
  const pick = walks.find(walk => walk.name === named) ?? walks[0];
  const nearest = pick === walks[0] && !named ? 'the nearest campus, ' : '';
  return `It’s about ${pick.minutes} minute${pick.minutes === 1 ? '' : 's'} on foot to ${nearest}${pick.name}, the same rough estimate as on the listing page: worked out from its street address, not a mapped route.`;
}

export function answerAboutListing(question: string, listing: Listing): string {
  const q = normalise(question);
  const has = (amenity: string) => listing.amenities.includes(amenity);
  const imported = Boolean(listing.source);
  const ask = imported ? `Check with ${listing.source!.name}` : 'Ask the owner with Contact the owner on its page';
  const notCollected = (what: string) => `The details RentCheck has from ${listing.source!.name} don’t say ${what}. ${ask}.`;
  const say = (text: string) => `${shortName(listing)}: ${text}`;

  if (/\b(?:bus(?:es)?|shuttle|transit|lx|ee|rexb|rexl)\b/.test(q)) {
    const campus = listing.source?.nearestCampus;
    return say(`I don’t have Rutgers bus stop locations, so I can’t say how close it is to a stop.${campus ? ` Its source lists ${campus} as the nearest campus.` : ''} Check Rutgers’ bus routes against the address${listing.address ? `, ${listing.address}` : ''}.`);
  }
  if (/\b(?:campus|walk(?:ing)?|far|distance|close to|near(?:by)?|commute|minutes)\b/.test(q) && !/\bwhere\b/.test(q)) {
    const campus = listing.source?.nearestCampus;
    const place = [listing.address, listing.neighborhood].filter(Boolean).join(', ') || listing.city;
    const walk = campusWalk(listing, q);
    if (walk) return say(`${walk} I don’t have bus routes or travel times. It’s at ${place}.`);
    return say(campus ? `Its source lists ${campus} as the nearest campus. I can’t estimate a walk from its address, and I don’t have bus routes or travel times. It’s at ${place}.` : `I can’t estimate its distance from campus from its address, and I don’t have bus routes or travel times. It’s at ${place}.`);
  }
  if (isSpatialQuestion(q)) {
    return say(`I can’t measure rooms from the chat.${listing.sqft > 0 ? ` It’s listed at ${listing.sqft.toLocaleString('en-US')} sq ft overall.` : ''}${imported ? '' : ' If it has a 3D tour, open it and use Ask about this place to check room sizes and furniture.'}`);
  }
  if (/\bfurnish(?:ed|ing)?\b|\bfurniture\b/.test(q)) {
    if (has('Furnished')) return say('Yes, it’s listed as furnished.');
    return say(imported ? notCollected('whether it’s furnished') : 'It isn’t listed as furnished.');
  }
  const amenity = AMENITIES.find(item => item.pattern.test(q));
  if (amenity) return say(has(amenity.amenity) ? amenity.yes : imported ? notCollected(`whether it has ${amenity.amenity.toLowerCase()}`) : `${amenity.no} ${ask}.`);
  if (imported && ASSISTANT_AMENITY.test(q)) {
    const what = /\b(?:pets?|dogs?|cats?|pet)/.test(q) ? 'whether pets are allowed' : /\bparking\b/.test(q) ? 'anything about parking' : /\butilit/.test(q) ? 'whether utilities are included' : 'anything about laundry';
    return say(notCollected(what));
  }
  if (/\b(?:available|availability|move[- ]?in|when can i|start date|lease (?:end|length)|until)\b/.test(q)) {
    if (!listing.available_from) return say(imported ? notCollected('when it’s available') : 'The listing doesn’t give a move-in date. Ask the owner.');
    return say(`It’s available from ${dateText(listing.available_from)}${listing.available_to ? ` through ${dateText(listing.available_to)}` : ''}.`);
  }
  if (/\b(?:where|address|located|location|neighbou?rhood)\b/.test(q)) {
    if (!listing.address) return say(`The source doesn’t give a street address. It’s in ${listing.neighborhood || listing.city}.`);
    return say(`It’s at ${listing.address}${imported ? '' : `, ${listing.city}, ${listing.state}`}${listing.neighborhood ? `, in ${listing.neighborhood}` : ''}.`);
  }
  const reply = answerQuestion(question, { listing, facts: null, tourAvailable: false });
  if (reply.kind === 'answer') return say(reply.text);
  return say(`The listing doesn’t say. ${ask}.`);
}
