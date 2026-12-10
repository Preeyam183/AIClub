import type { ListingType } from '../types';
import { normalizePlace } from './rentalSearch';
import { isCurrentListingReference, LISTING_NOUNS } from './chatContext';
import type { RentBasis, SearchCriteria } from './rentalSearch';

/**
 * A price-drop alert the renter mentioned. "interest" ("I'd consider this place if the rent drops")
 * needs a yes before anything is prepared; "request" ("notify me if ...") is consent.
 * `listing` is the address or name they gave; undefined means "this place".
 */
export interface AlertRequest {
  kind: 'interest' | 'request';
  listing?: string;
  below?: number;
  basis?: RentBasis;
  /** "Change my alert to $1,700": a new price for an alert that may already exist (saving replaces it). */
  update?: boolean;
  /** The message named both total and per bed, so the basis is a question, not something to borrow from a search. */
  basisOpen?: boolean;
}

/** What one renter message says. Fields the message doesn't mention stay undefined. */
export interface ParsedSearch {
  reply?: string;
  area?: string;
  beds?: SearchCriteria['beds'];
  maxRent?: number;
  rentBasis?: RentBasis;
  listingType?: ListingType;
  furnished?: boolean;
  pets?: boolean;
  /** "A room near…": a room rented on its own, not a whole apartment. */
  roomsOnly?: boolean;
  /** A short reply to a question: "yes", "no", "skip budget" or "change budget". */
  answer?: 'yes' | 'no' | 'skip-budget' | 'change-budget';
  /** A price-drop alert request; when set, the search fields are ignored. */
  alert?: AlertRequest;
  /** "Lowest price": show only the cheapest match. */
  show?: 'cheapest';
  /** Adjusts the previous search ("what about 3 bedrooms?") instead of starting a new one. */
  refine?: boolean;
  /** "Start over". */
  reset?: boolean;
  /** Set only by the basic-search fallback (never read from a model): this message was read by the built-in rules because Gemini was unavailable. */
  basic?: boolean;
  /** "Under $1,200": the budget excludes the amount itself. Read by rules from the renter's words, never from a model. */
  under?: boolean;
}

export type PendingQuestionKind = 'basis' | 'changeOrSkip' | 'newBudget'
  | 'alertListing' | 'alertConsent' | 'alertBasis' | 'alertRoomPrice' | 'alertThreshold' | 'alertSignIn';

export interface InterpretContext {
  /** Place names in the listing data, most specific first. Used locally; not sent to Gemini. */
  knownAreas: string[];
  /** The active search: the last one that ran, or the one waiting on a budget question. */
  filters?: SearchCriteria;
  /** The question RentCheck is waiting on, if any. */
  pendingQuestion?: { kind: PendingQuestionKind; text: string; maxRent?: number };
  bedConfirmation?: { kind: 'confirm' | 'count'; beds: SearchCriteria['beds'] };
  /** Whether the last search found any listings. */
  lastSearchHadMatches?: boolean;
}

/**
 * Turns a renter's message into search fields. `interpretLocally` handles common phrasings with
 * rules; a model-backed interpreter (e.g. Gemini returning ParsedSearch as JSON) can be passed to
 * `replyToRenter` instead without changing the chat or the matching.
 */
export type SearchInterpreter = (message: string, context: InterpretContext) => ParsedSearch | Promise<ParsedSearch>;

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 };
const NUMBER = String.raw`(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(\s?k\b)?`;
const BUDGET_PATTERNS = [
  new RegExp(String.raw`\b(?:up\s*to|under|below|less\s+than|at\s+most|no\s+more\s+than|not\s+over|max(?:imum)?(?:\s+of)?|budget(?:\s+(?:is|of))?(?:\s+(?:around|about))?|within|cap(?:ped)?\s+at|cheaper\s+than|lower\s+than|for|around|about|roughly)\s*:?\s*\$?\s?${NUMBER}`, 'g'),
  new RegExp(String.raw`<=?\s*\$?\s?${NUMBER}`, 'g'),
  // "1200 max", and "1200 each max" / "1200 per bed tops".
  new RegExp(String.raw`\$?\s?${NUMBER}\s*(?:(?:each|pp|per\s+(?:bed(?:room)?|person|head|room|month)|a\s+(?:bed|person|head|room|month)|\/\s*(?:bed|person|room|mo|month))\s*)?(?:or\s+less|or\s+under|or\s+below|max\b|tops\b)`, 'g'),
  new RegExp(String.raw`\$\s?${NUMBER}`, 'g'),
  new RegExp(String.raw`\b${NUMBER}\s*(?:dollars|bucks|usd|\/\s*(?:mo|month|bed(?:room)?|person|room)\b|(?:a|per)\s+(?:month|bed(?:room)?|person|room|head)\b)`, 'g'),
];
const PER_BED = /\b(?:per|each)\s+(?:bed|bedroom|person|head|room|roommate|tenant|occupant)s?\b|\ba\s+(?:bed|person|head|room|roommate)\b|\/\s*(?:bed|bedroom|person|room)\b|\beach\b|\bper[- ]bed\b|\bby the bed\b|\bpp\b|\b(?:private|shared|single)\s+room\b|\brooms?\s+(?:for\s+rent|in)\b/;
const TOTAL = /\btotal\b|\b(?:whole|entire|full)\s+(?:unit|place|apartment|apt|thing|rent)\b|\ball[- ]in\b|\bcombined\b|\baltogether\b|\bper\s+unit\b|\bfor\s+(?:the\s+)?(?:whole|entire)\b|\bfor everything\b/;
const BEDS = /\b(at\s+least\s+|min(?:imum)?\s+(?:of\s+)?)?(\d+|one|two|three|four|five|six|seven|eight)\s*(\+|plus|or\s+more)?\s*-?\s*(?:bed(?:room)?s?|br|bd|bdrms?|bdr)\b(\s*\+|\s+or\s+more|\s+plus)?/;
const ROOM = /\b(?:a|one|private|shared|single)\s+room\b|\brooms?\s+(?:for\s+rent|to\s+rent|in|near|on|around|by|at|close|under|up)\b|^rooms?\b/;
// Whole-message replies, checked with trailing punctuation removed.
const ANSWERS: [RegExp, NonNullable<ParsedSearch['answer']>][] = [
  [/^(?:skip(?: it| the budget| budget)?|no budget|any (?:price|budget)|(?:it )?doesn'?t matter|i don'?t care|don'?t care|no limit|remove (?:the )?budget)$/, 'skip-budget'],
  [/^(?:change(?: it| the budget| budget| my budget)?|(?:a )?(?:different|new) budget|update (?:the )?budget)$/, 'change-budget'],
  [/^(?:no|nope|nah|neither|not really|no thanks|no thank you|none)$/, 'no'],
  [/^(?:yes|yeah|yep|yup|sure|ok|okay|please|yes please|please do|do it|sounds good|go ahead|(?:yes,? )?email me)$/, 'yes'],
];
// Price-drop alerts. A request needs a notify phrase plus a drop; interest is a conditional drop on its own.
const NOTIFY = /\b(?:notify|alert|email|e-mail|text|ping)\s+me\b|\blet\s+me\s+know\b|\blmk\b|\bprice[- ](?:drop\s+)?alerts?\b|\bset\s+(?:up\s+)?an?\s+(?:price\s+)?alert\b|\bwatch\s+(?:the\s+)?(?:price|rent)\b/;
// "Watch this listing for me", "track the price of this apartment": asking for a watch with no price in it.
const WATCH = new RegExp(String.raw`^(?:(?:please|hey|ok(?:ay)?),?\s+)?(?:(?:can|could|would|will)\s+you\s+|i(?:'d| would)\s+(?:like|want)\s+(?:you\s+)?to\s+|i\s+want\s+to\s+)?(?:watch|track|monitor|keep\s+an\s+eye\s+on)\s+(?:the\s+)?(?:(?:price|rent)\b|(?:this|that|the)\s+(?:${LISTING_NOUNS})\b|it\b)`);
// "Change my alert to $1,700": a new price for an alert. Saving it again replaces the old one.
const EDIT_ALERT = /\b(?:change|update|edit|lower|raise|adjust|move|make)\s+(?:my|the)\s+(?:price[- ](?:drop\s+)?)?alert\b/;
// Ending one ("stop tracking this property", "don't email me") is never a new alert.
const END_ALERT = /\b(?:stop|cancel|end|quit|delete|remove|turn\s+off|disable|unsubscribe)\b.{0,25}\b(?:track(?:ing)?|watch(?:ing)?|alerts?|notif\w*|e-?mail(?:ing|s)?)\b|\b(?:don'?t|do\s+not|never)\s+(?:notify|alert|e-?mail|text|ping)\b|\bunsubscribe\b/;
const DROP = /\b(?:drops?|dropped|falls?|goes\s+down|comes\s+down|gets\s+cheaper|is\s+reduced|lowers?|decreases?|reduces?)\b/;
const GOES_BELOW = /\b(?:goes|gets|falls|is)\s+(?:below|under)\b/;
// "lmk when prioce hoes below 1000": a notify phrase, a condition and a price, even with the verb misspelled.
const BELOW_AMOUNT = /\b(?:below|under|less\s+than|lower\s+than|cheaper\s+than)\s*\$?\s?\d/;
// ...unless it names something to find ("lmk if there are places under 1000"): that's a search.
const SEARCH_NOUNS = /\b(?:any(?:thing|one|where)?|something|places?|apartments?|apts?|listings?|rooms?|studios?|bedrooms?|beds?|br|units?|homes?|houses?|flats?)\b/;
const CONDITIONAL = /\b(?:if|when|once)\b/;
const WERE_CHEAPER = /\b(?:were|was)\s+(?:cheaper|lower)\b/;
const ALERT_REFERENCES = [
  /\b(?:rent|price)\s+(?:at|for|of|on)\s+(.+?)\s+(?:drops?|dropped|falls?|goes|gets|comes|is|lowers?|decreases?|reduces?)\b/,
  /\b(?:if|when|once)\s+(.+?)\s+(?:drops?|dropped|falls?|goes|gets|comes|is|lowers?|decreases?|reduces?)\b/,
  /\b(?:alert|notify\s+me|email\s+me|let\s+me\s+know)\s+(?:about|for|on)\s+(.+?)(?=\s+(?:drops?|falls?|goes|is|if|when|below|under)\b|[,.!?]|$)/,
];

// "Pets aren't a requirement anymore", "I don't need it furnished": the renter is dropping a preference.
const DROPPED = /(?:(?:\bnot|n't|\b(?:isnt|arent))\s+(?:a\s+)?(?:requirements?|required|needed|necessary|important|essential)|(?:don'?t|do\s+not|doesn'?t|does\s+not|no\s+longer)\s+(?:need|require|care)|(?:don'?t|do\s+not|doesn'?t|does\s+not)\s+matter|(?:remove|ignore|forget|skip)\b)/;
/** true: asked for; false: explicitly dropped (clears an earlier filter); undefined: not mentioned. */
function preference(text: string, subject: RegExp, absent?: RegExp): boolean | undefined {
  if (!subject.test(text)) return undefined;
  if (DROPPED.test(text)) return false;
  return absent?.test(text) ? undefined : true;
}

/**
 * The listing an alert names, if it names one. Every pattern is tried and phrases that only point at the open
 * listing ("this property", "the rent", "it") are skipped, so "set an alert for 77 Quillen Lane when rent drops"
 * keeps its address instead of stopping at "when rent drops".
 */
function alertListing(text: string): string | undefined {
  for (const pattern of ALERT_REFERENCES) {
    const match = text.match(pattern);
    if (!match) continue;
    const reference = match[1].replace(/^(?:the\s+)?(?:total\s+)?(?:rent|price)(?:\s+(?:per|a)\s+(?:bed|bedroom|room))?\s+(?:at|for|of|on)\s+/, '').replace(/[,.!?'"]+$/, '').trim()
      // "the total or per-bed price" is a price, not a listing name.
      .replace(/\b(?:total|monthly|per[- ]bed)\s+(?:(?:or|and|\/)\s+)?(?:(?:total|monthly|per[- ]bed)\s+)?(?=(?:rent|price)$)/, '');
    if (reference && reference.length <= 60 && !isCurrentListingReference(reference)) return reference;
  }
  return undefined;
}
// An unfamiliar place name only counts when the message is about housing, so "is it safe at night?"
// isn't read as a search near "Night".
const HOUSING_WORDS = /\b(?:apartments?|apts?|places?|rooms?|bedrooms?|beds?|br|studios?|housing|rent|rentals?|leases?|subleases?|sublets?|listings?|homes?|houses?|units?|flats?)\b|\$|\d/;
const STUDIO = /\bstudios?\b|\befficienc(?:y|ies)\b/;
const PLACE = /\b(?:near|in|around|on|by|close\s+to|next\s+to|off|at|walking\s+distance\s+(?:to|of|from))\s+(?:the\s+)?([a-z][a-z0-9.'/ -]*?)(?=\s+(?:up\s+to|under|below|for|with|that|and|or|per|less|max|budget|around|at|no|which|where|starting|from|total|furnished|pets?|please|if|but|near|in|on|by|a|each)\b|[,.!?;:$]|$)/;
// Every listing is in the Rutgers area, so "near Rutgers" doesn't narrow the search.
const NOT_PLACES = new Set(['rutgers', 'rutgers university', 'ru', 'total', 'budget', 'my budget', 'a budget', 'campus', 'town', 'area', 'the area', 'city', 'house', 'a house', 'apartment', 'an apartment', 'building', 'a building', 'month', 'a month', 'person', 'rent', 'most', 'least', 'all', 'general', 'mind', 'my price range', 'price range', 'range']);
const MONTHS = /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/;
const REFINE = /^\s*(?:and|also|only|now|what\s+about|how\s+about|instead|make\s+it|change\s+(?:it|that)\s+to|actually|same\s+but|but)\b|\binstead\b/;
const RESET = /^\s*(?:start\s+over|reset|clear|new\s+search|never\s*mind)\b/;

const CHEAPEST = /\b(?:lowest|cheapest|least\s+expensive)\b/;

/** The first known area named in `text`, in the listing data's spelling. */
function knownAreaIn(text: string, knownAreas: string[]): string | undefined {
  const padded = ` ${normalizePlace(text)} `;
  return knownAreas.find(area => area.split('/').map(normalizePlace).some(key => key && padded.includes(` ${key} `)));
}

/** Maps a place name (e.g. from Gemini) onto the listing data's spelling; drops ones that cover every listing. */
export function canonicalArea(area: string, knownAreas: string[]): string | undefined {
  const known = knownAreaIn(area, knownAreas);
  if (known) return known;
  const place = area.trim().toLowerCase().replace(/\s+campus$/, '');
  return place && !NOT_PLACES.has(place) ? area.trim().slice(0, 80) : undefined;
}

const titleCase = (text: string) => text.replace(/\b[a-z]/g, letter => letter.toUpperCase());

const MIN_RENT = 100;
const MAX_RENT = 100000;
const numberValue = (value: string, thousands?: string) => Number(value.replace(/,/g, '')) * (thousands ? 1000 : 1);

function readAmount(value: string, thousands?: string) {
  const amount = numberValue(value, thousands);
  return Number.isFinite(amount) && amount >= MIN_RENT && amount <= MAX_RENT ? Math.round(amount) : null;
}

/** An amount the renter typed that can't be a monthly rent. `amount` is the number without its sign. */
export interface InvalidAmount { amount: number; reason: 'negative' | 'too-low' | 'too-high' }

/** Money amounts in a message, read by rules before any interpreter (a model would quietly fix or drop them). */
export interface AmountCheck {
  /** The first amount that can't be a rent: negative, under $100 (including $0) or over $100,000. */
  invalid?: InvalidAmount;
  /** "between $1,000 and $1,500", "$1,200-$1,500". There's no minimum-rent filter, so only `max` is searched. */
  range?: { min: number; max: number; text: string };
}

const AMOUNT = String.raw`(\$\s?)?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(\s?k\b)?`;
// Words right before a number that make it a budget ("under 50"); "for", "around" and "about" are too loose ("for 2").
const BUDGET_BEFORE = /(?:\bup\s*to|\bunder|\bbelow|\bless\s+than|\bat\s+most|\bno\s+more\s+than|\bnot\s+over|\bmax(?:imum)?(?:\s+of)?|\bbudget(?:\s+(?:is|of))?(?:\s+(?:around|about))?|\bwithin|\bcap(?:ped)?\s+at|\bcheaper\s+than|\blower\s+than)\s*:?\s*$/;
// Words right after a number that make it money ("50 dollars", "900 per bed", "1200 each max").
const MONEY_AFTER = /^\s*(?:dollars|bucks|usd|\/\s*(?:mo|month|bed|bedroom|person|room)\b|(?:a|per)\s+(?:month|bed(?:room)?|person|room|head)\b|each\b|pp\b|total\b|or\s+(?:less|under|below)\b|max\b|tops\b)/;
// ...and words that make it something else ("2 bedrooms", "5 minutes", "3+").
const NOT_MONEY_AFTER = /^\s*(?:\+|-?\s*(?:bed(?:room)?s?|br|bd|bdrms?|bdr|baths?|bathrooms?|rooms?|people|persons?|roommates?|tenants?|min(?:ute)?s?|miles?|blocks?|weeks?|months?|years?|days?|hours?|ft|feet|sq|floors?|units?|places?)\b)/;
const BETWEEN = new RegExp(String.raw`\bbetween\s+${AMOUNT}\s+and\s+${AMOUNT}`, 'g');
// Not after a digit, so "2-3 bedrooms" and phone numbers aren't read as "2" to "3"; money is checked below.
const DASH_RANGE = new RegExp(String.raw`(?<![\d.,$])${AMOUNT}\s*(?:-|–|—|\bto\b)\s*${AMOUNT}`, 'g');
const SIGNED_AMOUNT = new RegExp(String.raw`(?<![\w.,$-])([-−–]\s?)?(\$\s?)?([-−]\s?)?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(\s?k\b)?`, 'g');

function amountProblem(value: number, negative: boolean): InvalidAmount | undefined {
  if (negative && value > 0) return { amount: value, reason: 'negative' };
  if (value < MIN_RENT) return { amount: value, reason: 'too-low' };
  if (value > MAX_RENT) return { amount: value, reason: 'too-high' };
  return undefined;
}

/** Reads budget ranges and impossible amounts (negative, $0, $50, $500,000) so they're never silently changed or dropped. */
export function checkAmounts(message: string): AmountCheck {
  let text = normalize(message);
  let range: AmountCheck['range'];
  for (const pattern of [BETWEEN, DASH_RANGE]) {
    for (const match of text.matchAll(pattern)) {
      const [whole, dollarA, a, kA, dollarB, b, kB] = match;
      const after = text.slice(match.index! + whole.length);
      const before = text.slice(0, match.index);
      const values = [numberValue(a, kA), numberValue(b, kB)].sort((x, y) => x - y);
      if (NOT_MONEY_AFTER.test(after) && !dollarA && !dollarB) continue;
      const money = dollarA || dollarB || kA || kB || MONEY_AFTER.test(after) || BUDGET_BEFORE.test(before)
        || (pattern === BETWEEN && values[1] >= MIN_RENT);
      if (!money) continue;
      const problem = amountProblem(values[1], false);
      if (problem) return { invalid: problem };
      range ??= { min: values[0], max: Math.round(values[1]), text: whole };
      text = text.replace(whole, ' ');
    }
  }
  for (const match of text.matchAll(SIGNED_AMOUNT)) {
    const [whole, signBefore, dollar, signAfter, digits, thousands] = match;
    const after = text.slice(match.index! + whole.length);
    const before = text.slice(0, match.index);
    if (!dollar && NOT_MONEY_AFTER.test(after)) continue;
    if (!(dollar || thousands || MONEY_AFTER.test(after) || BUDGET_BEFORE.test(before))) continue;
    const problem = amountProblem(numberValue(digits, thousands), Boolean(signBefore || signAfter));
    if (problem) return range ? { invalid: problem, range } : { invalid: problem };
  }
  return range ? { range } : {};
}

/** "$50 is less than any monthly rent listed on RentCheck." `purpose` words a negative amount for a budget or an alert. */
export function invalidAmountText({ amount, reason }: InvalidAmount, purpose: 'budget' | 'alert'): string {
  const shown = `$${amount.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  if (reason === 'negative') return purpose === 'budget' ? `A budget can’t be negative (you wrote −${shown}).` : `A price to watch for can’t be negative (you wrote −${shown}).`;
  return `${shown} is ${reason === 'too-low' ? 'less' : 'more'} than any monthly rent listed on RentCheck.`;
}

function takeBudget(text: string): { amount?: number; rest: string } {
  for (const pattern of BUDGET_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const amount = readAmount(match[1], match[2]);
      if (amount != null) return { amount, rest: text.replace(match[0], ' ') };
    }
  }
  return { rest: text };
}

const UNDER_AMOUNT = new RegExp(String.raw`\b(?:under|below|less\s+than|cheaper\s+than|lower\s+than)\s*:?\s*\$?\s?${NUMBER}`, 'g');

/**
 * Whether the renter put `amount` as "under $X" ("below", "less than"), which excludes $X itself.
 * "Up to", "at most", "max", "around", "or less" and a bare amount include it.
 */
export function saysUnder(message: string, amount: number): boolean {
  return [...normalize(message).matchAll(UNDER_AMOUNT)].some(match => readAmount(match[1], match[2]) === amount);
}

function takeBeds(text: string): { beds?: SearchCriteria['beds']; rest: string } {
  const match = text.match(BEDS);
  if (match) {
    const count = NUMBER_WORDS[match[2]] ?? Number(match[2]);
    if (Number.isInteger(count) && count <= 20) {
      const orMore = Boolean(match[1] || match[3] || match[4]);
      return { beds: orMore ? { min: count } : { min: count, max: count }, rest: text.replace(match[0], ' ') };
    }
  }
  const studio = text.match(STUDIO);
  return studio ? { beds: { min: 0, max: 0 }, rest: text.replace(studio[0], ' ') } : { rest: text };
}

function findArea(text: string, knownAreas: string[], aboutHousing: boolean): string | undefined {
  const known = knownAreaIn(text, knownAreas);
  if (known) return known;
  const match = aboutHousing ? text.match(PLACE) : null;
  if (!match) return undefined;
  const place = match[1].trim().replace(/\s+campus$/, '').replace(/[.'-]+$/, '').trim();
  if (!place || NOT_PLACES.has(place) || MONTHS.test(place) || place.split(/\s+/).length > 5) return undefined;
  return titleCase(place);
}

const normalize = (message: string) => message.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();

/** A whole-message short reply ("yes", "nope", "skip budget"), read without a model. */
export function shortAnswer(message: string): ParsedSearch['answer'] {
  const bare = normalize(message).replace(/[.!?]+$/, '').trim();
  return ANSWERS.find(([pattern]) => pattern.test(bare))?.[1];
}

/** Whether the message names bedrooms in a form these rules read: "5 bedrooms", "5BR", "three-bed", "studio". */
/**
 * Whether a message says more than one person is renting ("my friend and I", "we", "$1,200 each") without
 * naming a bedroom count. The rules can't tell whether that means one bedroom each or a shared place, so
 * basic search asks instead of guessing.
 */
export function impliesSeveralPeople(message: string): boolean {
  const text = normalize(message);
  return /\b(?:my|our)\s+(?:friends?|roommates?|room\s?mates?|partner|girlfriend|boyfriend|wife|husband|spouse|sisters?|brothers?|siblings?|classmates?|housemates?)\b|\b(?:me\s+and|and\s+i|we|us|each|per\s+person|apiece|between\s+us|split)\b/.test(text);
}

export function mentionsBedrooms(message: string): boolean {
  const text = normalize(message);
  return BEDS.test(text) || STUDIO.test(text) || takeBeds(takeBudget(text).rest).beds !== undefined;
}

/** A whole-message bedroom count, read without a model: "4", "four", "4+", "4 bedrooms", "a studio". */
export function readBedCount(message: string): SearchCriteria['beds'] | undefined {
  const text = normalize(message).replace(/[.!?]+$/, '')
    .replace(/^(?:(?:i\s+(?:want|need)|make\s+it|just|only|a|an)\s+)+/, '').replace(/\s+(?:please|instead)$/, '').trim();
  const bare = text.match(/^(\d{1,2}|one|two|three|four|five|six|seven|eight)\s*(\+|plus|or\s+more)?$/);
  if (bare) {
    const count = NUMBER_WORDS[bare[1]] ?? Number(bare[1]);
    if (count > 20) return undefined;
    return bare[2] ? { min: count } : { min: count, max: count };
  }
  const { beds, rest } = takeBeds(text);
  return beds && !rest.trim() ? beds : undefined;
}

const defined = <T extends object>(value: T) => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;

/**
 * An answer to "Did you mean two bedrooms?" or "How many bedrooms?", read without a model: "yes",
 * "no", "two", "3 bedrooms", and a yes or no followed by a count ("Yes, two bedrooms", "no, 3").
 * Empty when the message is something else.
 */
export function readBedsAnswer(message: string): Pick<ParsedSearch, 'answer' | 'beds'> {
  const answer = shortAnswer(message);
  const beds = readBedCount(message);
  if (answer || beds) return defined({ answer, beds });
  const lead = normalize(message).match(/^(yes|yeah|yep|yup|correct|right|no|nope|nah)\b[\s,.!:;-]*(.+)$/);
  const count = lead && readBedCount(lead[2]);
  if (!lead || !count) return {};
  return { answer: /^n/.test(lead[1]) ? 'no' : 'yes', beds: count };
}

/** Rule-based interpreter for common renter phrasings; no network calls. */
export const interpretLocally: SearchInterpreter = (message, context) => {
  if (context.bedConfirmation) {
    const { answer, beds } = readBedsAnswer(message);
    if (beds || answer) return defined({ beds, answer });
  }

  const text = normalize(message);
  if (RESET.test(text)) return { reset: true };
  const answer = shortAnswer(text);
  if (answer) return { answer };
  const ending = END_ALERT.test(text);
  const watching = WATCH.test(text);
  const editing = EDIT_ALERT.test(text);
  const notify = !ending && (NOTIFY.test(text) || watching || editing);
  const conditionalPrice = CONDITIONAL.test(text) && BELOW_AMOUNT.test(text) && !SEARCH_NOUNS.test(text.replace(new RegExp(PER_BED.source, 'g'), ' '));
  const request = notify && (DROP.test(text) || GOES_BELOW.test(text) || conditionalPrice || watching || editing || /\bprice[- ](?:drop\s+)?alert|\bset\s+(?:up\s+)?an?\s+(?:price\s+)?alert/.test(text));
  const interest = !notify && !ending && CONDITIONAL.test(text) && (DROP.test(text) || WERE_CHEAPER.test(text));
  // An impossible amount ("-900", "$50") is left out rather than misread ("-900" isn't 900); the chat asks again.
  const amounts = checkAmounts(text);
  if (request || interest) {
    const perBedAlert = PER_BED.test(text);
    const totalAlert = TOTAL.test(text);
    const below = amounts.invalid ? undefined : takeBudget(text).amount;
    const alert: AlertRequest = {
      kind: request ? 'request' : 'interest',
      listing: alertListing(text),
      below,
      // Only a basis the message states. Saying both "total" and "per bed" leaves it open, so the alert asks which one.
      // (A search's budget basis is not an alert's: priceAlerts decides from the listing and, for results on screen, the search.)
      basis: perBedAlert && totalAlert ? undefined : perBedAlert ? 'per_bed' : totalAlert ? 'total' : undefined,
      update: editing || undefined,
      basisOpen: perBedAlert && totalAlert ? true : undefined,
    };
    return { alert: Object.fromEntries(Object.entries(alert).filter(([, value]) => value !== undefined)) as AlertRequest };
  }
  const roomsOnly = ROOM.test(text);
  // A room's price is its rent per bed.
  const perBed = roomsOnly || PER_BED.test(text);
  const total = TOTAL.test(text);
  // A range searches up to its upper limit (there's no minimum-rent filter; the chat says so).
  const budget = amounts.invalid ? { amount: undefined, rest: takeBudget(text).rest }
    : amounts.range ? { amount: amounts.range.max, rest: text.replace(amounts.range.text, ' ') } : takeBudget(text);
  const beds = takeBeds(budget.rest);
  const parsed: ParsedSearch = {
    area: findArea(beds.rest, context.knownAreas, HOUSING_WORDS.test(text)),
    beds: beds.beds,
    maxRent: budget.amount,
    rentBasis: roomsOnly ? 'per_bed' : perBed !== total ? (perBed ? 'per_bed' : 'total') : undefined,
    roomsOnly: roomsOnly || undefined,
    listingType: /\bsub-?(?:leases?|lets?|letting)\b/.test(text) ? 'Sublease' : undefined,
    furnished: preference(text.replace(/\bunfurnished\b/g, ''), /\bfurnished\b/),
    pets: preference(text, /\bpets?\b|\bdogs?\b|\bcats?\b/, /\bno\s+pets?\b/),
    refine: REFINE.test(text) || undefined,
    show: CHEAPEST.test(text) ? 'cheapest' : undefined,
  };
  return Object.fromEntries(Object.entries(parsed).filter(([, value]) => value !== undefined)) as ParsedSearch;
};
