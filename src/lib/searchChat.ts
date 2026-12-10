import type { Listing } from '../types';
import { money } from './listings';
import { describeCriteria, hasCriteria, knownAreas, listingName, matchesArea, searchListings } from './rentalSearch';
import type { ListingMatch, SearchCriteria } from './rentalSearch';
import { checkAmounts, impliesSeveralPeople, interpretLocally, invalidAmountText, mentionsBedrooms, readBedsAnswer, saysUnder } from './searchInterpreter';
import type { InterpretContext, ParsedSearch, SearchInterpreter } from './searchInterpreter';
import { ALERT_QUESTION_KINDS, continueAlert, rejectAlertAmount, startAlert } from './priceAlerts';
import type { AlertAccount, AlertPreview, AlertState } from './priceAlerts';
import { fairHousingConcern, fairHousingText, findHelp, mentionsEmail, normalise } from './chatKnowledge';
import type { ChatLink, HelpContext, Topic } from './chatKnowledge';
import { answerAboutListing, answerAcross, pickPlace, placeChoices, propertyTarget } from './chatProperty';
import type { PropertyTarget } from './chatProperty';

export const BUDGET_QUESTION = 'Total rent or rent per bed?';
export const BUDGET_OPTIONS = ['Total rent', 'Rent per bed'];
export const CHANGE_OR_SKIP_QUESTION = 'Do you want to change the budget or skip it?';
export const CHANGE_OR_SKIP_OPTIONS = ['Change budget', 'Skip budget'];
export const NEW_BUDGET_QUESTION = 'What’s your new monthly budget? For example, “$1,000 per bed” or “$2,000 total.”';
const RESULT_LIMIT = 8;
export const HELP = 'I can find places to rent by area, bedrooms and budget. Try “Studio near College Ave under $1,500.”';
export const NO_MATCH_FOLLOW_UP = 'Okay. Want to try a different area, a higher budget, or fewer filters?';
export const CONFIRM_OPTIONS = ['Yes', 'No'];
export const BEDS_COUNT_QUESTION = 'How many bedrooms do you want?';
export const BUDGET_EXAMPLE = 'What’s your monthly budget? For example, “$1,000 per bed” or “$2,000 total.”';
/** Said when a renter gives a range: RentCheck filters by maximum rent only. */
export const rangeNote = (max: number) => `RentCheck doesn’t filter by minimum rent, so I searched up to ${money(max)}.`;
export const WHICH_PLACE = 'Which place do you mean? Tell me its address (like “42 Maple Street”), or search first and ask about one of the results.';
export const WHICH_OF = 'Which place do you mean?';
export const EMAIL_NOT_NEEDED = 'You don’t need to share your email address here, and I don’t use it for searching. To sign in or create an account, choose Log in or Sign up at the top right. If you set up a price-drop alert, I’ll ask for it at that step.';
export const BACK_TO_SEARCH = 'Back to your earlier search.';
/** "Go back to my earlier search", "previous results". */
const BACK = /\b(?:go |take me |switch )?back to (?:my |the )?(?:earlier|previous|last|old|first|original|other) (?:search|results|list|places)\b|\b(?:previous|earlier) (?:search|results) again\b|\b(?:show|run) (?:me )?(?:my |the )?(?:previous|earlier) (?:search|results)\b/;
const BACK_TO_CURRENT = /^(?:(?:ok(?:ay)?|thanks|got it)[,.!]?\s+)?(?:(?:go|take me|get me) )?back to (?:my |the )?(?:search|results|listings|places)[.!]?$/;
/** A question rather than an answer to one of the chat's own questions ("yes", "Save alert", "$1,800"). */
const ASKS = /\?\s*$|^(?:how|what|what's|where|when|why|which|who|can|could|do|does|is|are|will|would|should|tell me|i (?:want|need) to (?:know|list|post|sign|log|change|edit|remove|delete)|i (?:forgot|can't|cannot|didn't|don't know|never got))\b/;
export const OUT_OF_AREA = 'RentCheck covers New Brunswick and the area around the Rutgers–New Brunswick campuses (College Ave, Busch, Livingston and Cook/Douglass).';

const COUNT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
const countWord = (count: number) => COUNT_WORDS[count] ?? String(count);

/** "five bedrooms", "one bedroom", "three or more bedrooms", "a studio". */
function bedsPhrase({ min, max }: NonNullable<SearchCriteria['beds']>): string {
  if (max === 0) return 'a studio';
  if (max === undefined) return `${countWord(min)} or more bedrooms`;
  if (min === max) return `${countWord(min)} bedroom${min === 1 ? '' : 's'}`;
  return `${min === 0 ? 'a studio' : countWord(min)} to ${countWord(max)} bedrooms`;
}
const sameBeds = (a: SearchCriteria['beds'], b: SearchCriteria['beds']) => a?.min === b?.min && a?.max === b?.max;

type BudgetStep = 'basis' | 'changeOrSkip' | 'newBudget';
const QUESTIONS: Record<BudgetStep, ChatReply> = {
  basis: { kind: 'question', text: BUDGET_QUESTION, options: BUDGET_OPTIONS },
  changeOrSkip: { kind: 'question', text: CHANGE_OR_SKIP_QUESTION, options: CHANGE_OR_SKIP_OPTIONS },
  newBudget: { kind: 'question', text: NEW_BUDGET_QUESTION, options: [] },
};

export interface ChatState {
  /** The last search that ran, so "what about 3 bedrooms?" can adjust it. */
  last?: SearchCriteria;
  /** How many listings the last search found. */
  lastMatches?: number;
  /** A search waiting on a budget question; `criteria` holds the renter's other filters. */
  pending?: { criteria: SearchCriteria; maxRent?: number; under?: boolean; asked?: BudgetStep };
  /** Ids of the listings in the last results, for "this place". */
  lastShown?: string[];
  /** A price-drop alert being prepared. */
  alert?: AlertState;
  /** The search before the current one, for "go back to my earlier search". */
  previous?: SearchCriteria;
  /** The place being discussed, so "is it furnished?" follows "does 66 Sicard allow pets?". */
  focus?: string;
  /** The topic of the last answer about RentCheck, for short follow-ups. */
  topic?: Topic;
  /** A question about a place, waiting for "Which place do you mean?". */
  about?: { question: string; ids: string[] };
  /**
   * A bedroom count the interpreter read from a message that doesn't plainly name one ("5 befroom"):
   * `parsed` is that reading, kept until the renter confirms it ('confirm') or gives the count ('count').
   */
  bedsCheck?: { parsed: ParsedSearch; asked: 'confirm' | 'count' };
}

export type ChatReply =
  | { kind: 'results'; text: string; criteria: SearchCriteria; matches: ListingMatch[]; total: number }
  | { kind: 'question'; text: string; options: string[] }
  | { kind: 'help'; text: string }
  | { kind: 'alert-preview'; text: string; preview: AlertPreview }
  /** An answer about RentCheck or about a listing, with pages to open. */
  | { kind: 'answer'; text: string; links: ChatLink[]; listing?: Listing };

type Draft = Omit<ParsedSearch, 'refine' | 'reset' | 'answer' | 'show' | 'reply'>;

const defined = <T extends object>(value: T) => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;

function draftOf(parsed: ParsedSearch): Draft {
  const { refine: _refine, reset: _reset, answer: _answer, show: _show, reply: _reply, basic: _basic, ...draft } = parsed;
  return defined(draft);
}

function draftFromCriteria({ budget, ...rest }: SearchCriteria, pendingRent?: number, pendingUnder?: boolean): Draft {
  return defined({ ...rest, maxRent: budget?.max ?? pendingRent, rentBasis: budget?.basis, under: budget ? budget.under : pendingUnder });
}

/** A preference said as `false` ("pets aren't a requirement anymore") has done its work by clearing the earlier filter: it isn't a filter itself. */
function criteriaOf({ maxRent, rentBasis, under, furnished, pets, ...rest }: Draft): SearchCriteria {
  return defined({ ...rest, ...(furnished ? { furnished } : {}), ...(pets ? { pets } : {}), budget: maxRent !== undefined && rentBasis ? { max: maxRent, basis: rentBasis, ...(under ? { under: true } : {}) } : undefined });
}

function resultsReply(listings: Listing[], criteria: SearchCriteria, cheapestOnly = false): ChatReply {
  const { matches, roomOnlyExcluded } = searchListings(listings, criteria);
  const description = describeCriteria(criteria);
  // A place none of the listings are in (another town): say what RentCheck covers rather than suggest nearby places.
  if (!matches.length && criteria.area && !listings.some(listing => listing.status === 'published' && matchesArea(listing, criteria.area!))) {
    return { kind: 'results', criteria, matches, total: 0, text: `I don’t have any listings in ${criteria.area}. ${OUT_OF_AREA}` };
  }
  if (!matches.length) {
    const roomNote = roomOnlyExcluded ? ` ${roomOnlyExcluded} room-only price${roomOnlyExcluded === 1 ? ' was' : 's were'} left out, because the rent for one room can’t cover a total-rent budget.` : '';
    return { kind: 'results', criteria, matches, total: 0, text: `No listings match ${description}.${roomNote} Try a wider budget, a nearby area, or fewer filters.` };
  }
  const startingNote = ' “Starting at” prices are the low end of a range, so confirm the exact unit price with the landlord.';
  if (cheapestOnly) {
    // Matches are sorted cheapest first by the budget's basis (per bed or total rent).
    const [cheapest] = matches;
    const text = matches.length === 1 ? `Only one listing matches ${description}: ${listingName(cheapest.listing)}.` : `The lowest price among the ${matches.length} listings matching ${description} is ${listingName(cheapest.listing)}.`;
    return { kind: 'results', criteria, matches: [cheapest], total: matches.length, text: `${text}${cheapest.price.starting ? startingNote : ''}` };
  }
  const shown = matches.slice(0, RESULT_LIMIT);
  const count = `${matches.length} listing${matches.length === 1 ? ' matches' : 's match'} ${description}.`;
  const more = matches.length > RESULT_LIMIT ? ` Here are the ${RESULT_LIMIT} lowest-priced.` : '';
  const starting = shown.some(match => match.price.starting) ? startingNote : '';
  return { kind: 'results', criteria, matches: shown, total: matches.length, text: `${count}${more}${starting}` };
}

/** A reply that only answers the budget question: a basis, an amount, or yes/no/skip/change. */
function answersBudgetQuestion(parsed: ParsedSearch) {
  const keys = Object.keys(parsed);
  return keys.length > 0 && keys.every(key => key === 'rentBasis' || key === 'maxRent' || key === 'answer');
}

/**
 * A follow-up that changes the kind of place drops what no longer fits: bedrooms (or a studio) replace
 * "rooms only", and a room replaces the bedroom count. A room's price is its rent per bed, so a room
 * budget is per bed; a whole-apartment total doesn't carry over to a room, and a per-bed basis that
 * only came from a room search isn't assumed for a new apartment budget.
 */
function withoutConflicts(draft: Draft, previous: Draft | undefined, said: Draft): Draft {
  const result = { ...draft };
  if (previous?.roomsOnly && said.beds && !said.roomsOnly) {
    delete result.roomsOnly;
    if (said.maxRent !== undefined && !said.rentBasis) delete result.rentBasis;
  }
  if (said.roomsOnly && previous?.beds && !said.beds) {
    delete result.beds;
    if (said.maxRent === undefined && previous.rentBasis === 'total') { delete result.maxRent; delete result.rentBasis; }
  }
  if (result.roomsOnly && result.maxRent !== undefined) result.rentBasis = 'per_bed';
  // "Under" belongs to the amount it was said with: a new amount brings its own wording.
  if (result.maxRent === undefined || (said.maxRent !== undefined && !said.under)) delete result.under;
  return result;
}

function withoutBedsCheck({ bedsCheck: _check, ...rest }: ChatState): ChatState { return rest; }

function searchState(state: ChatState, criteria: SearchCriteria, reply: ChatReply): ChatState {
  const changed = state.last && JSON.stringify(state.last) !== JSON.stringify(criteria);
  return defined({
    last: criteria, lastMatches: reply.kind === 'results' ? reply.total : 0,
    lastShown: reply.kind === 'results' ? reply.matches.map(match => match.listing.id) : [],
    previous: changed ? state.last : state.previous,
  });
}

/** The filters a parsed message sets for a search (not flags like "furnished", which also describe a place). */
const searchesFor = (parsed: ParsedSearch) => ['area', 'beds', 'maxRent', 'roomsOnly', 'listingType'].some(key => parsed[key as keyof ParsedSearch] !== undefined);

const NO_OWN_LISTING = 'I don’t see a listing posted from this account. Choose List a place to post one, and I can compare its rent with similar places once it’s published.';

/** What the chat remembers about the open page: the listing last discussed, and a question about which place. */
export function afterNavigation(state: ChatState, previousPage: string | null | undefined, page: string | null | undefined): ChatState {
  if ((previousPage ?? null) === (page ?? null)) return state;
  // The place last discussed belonged to the old page, so "it" doesn't carry over. A write that was waiting for an answer about
  // one listing (an alert's consent, price or basis) doesn't carry to a different page either; the renter can ask again there.
  const { focus: _focus, about: _about, ...rest } = state;
  const waiting = rest.alert && rest.alert.asked !== 'signIn' && rest.alert.draft.listingId && rest.alert.draft.listingId !== page;
  return waiting ? { ...rest, alert: undefined } : rest;
}

function propertyReply(state: ChatState, message: string, target: Exclude<PropertyTarget, { kind: 'which' }>): { state: ChatState; reply: ChatReply } {
  if (target.kind === 'none-owned') return { state, reply: { kind: 'help', text: NO_OWN_LISTING } };
  if (target.kind === 'one') return { state: { ...state, focus: target.listing.id }, reply: { kind: 'answer', text: answerAboutListing(message, target.listing), links: [], listing: target.listing } };
  if (target.kind === 'across') return { state, reply: { kind: 'answer', text: answerAcross(target.listings, target.feature), links: [] } };
  const choices = placeChoices(target.listings);
  return { state: { ...state, about: { question: message, ids: choices.map(choice => choice.id) } }, reply: { kind: 'question', text: WHICH_OF, options: choices.map(choice => choice.label) } };
}

/**
 * Everything that isn't a search, in order: fair-housing refusals, email addresses (never needed
 * here), questions about a particular listing, questions about RentCheck itself, and going back to
 * an earlier search. Null means it's a search (or an answer to the chat's question).
 */
async function answerOtherTopics(state: ChatState, message: string, local: ParsedSearch, listings: Listing[], help: HelpContext, focusId?: string, ownedIds?: string[]): Promise<{ state: ChatState; reply: ChatReply } | null> {
  const fair = fairHousingConcern(message);
  if (fair) return { state, reply: { kind: 'help', text: fairHousingText(fair) } };
  if (!state.alert && mentionsEmail(message)) return { state, reply: { kind: 'help', text: EMAIL_NOT_NEEDED } };
  // "How do price-drop alerts work?" reads like an alert with no place or price; it's a question about them.
  const alertRequest = local.alert && (local.alert.listing || local.alert.below !== undefined || !ASKS.test(normalise(message)));
  if (alertRequest || local.reset) return null;
  // While the chat waits for an answer ("Total rent or rent per bed?", "Save this alert?"), only a
  // plain question changes the subject, so answers like "yes, save it" keep going to the question.
  const waiting = Boolean(state.alert || state.pending || state.bedsCheck);
  if (waiting && !ASKS.test(normalise(message))) return null;
  const target = propertyTarget(message, listings, { shownIds: state.lastShown, focusId, searchCriteria: searchesFor(local), ownedIds });
  if (target && target.kind !== 'which') return propertyReply(state, message, target);
  const answer = findHelp(message, help, state.topic);
  if (answer) return { state: { ...state, topic: answer.topic }, reply: { kind: 'answer', text: answer.text, links: answer.links } };
  if (target) return { state, reply: { kind: 'help', text: WHICH_PLACE } };
  if (state.previous && BACK.test(normalise(message))) {
    const previous = state.previous;
    const reply = resultsReply(listings, previous);
    reply.text = `${BACK_TO_SEARCH} ${reply.text}`;
    return { state: searchState(state, previous, reply), reply };
  }
  // After a question about something else, "back to my search" shows the search still in place.
  if (state.last && BACK_TO_CURRENT.test(normalise(message))) {
    const reply = resultsReply(listings, state.last);
    return { state: { ...state, lastMatches: reply.kind === 'results' ? reply.total : state.lastMatches, lastShown: reply.kind === 'results' ? reply.matches.map(match => match.listing.id) : state.lastShown }, reply };
  }
  return null;
}

/**
 * One turn of the rental-search chat: interpret the message, ask whether a budget is total rent or
 * per bed when that matters, and otherwise return matching listings. Pure apart from the
 * interpreter, so the same flow works with a local or model-backed interpreter.
 */
export async function replyToRenter(
  state: ChatState,
  message: string,
  { listings, interpret = interpretLocally, account = null, savingEnabled = false, help: helpContext, pageListingId, accountId = null }: {
    listings: Listing[]; interpret?: SearchInterpreter; account?: AlertAccount | null; savingEnabled?: boolean;
    /** The listing open on the page: "is it furnished?" means that one. */
    pageListingId?: string;
    /** The signed-in account, so "my listing" means one it posted and not anyone else's. */
    accountId?: string | null;
    /** What's switched on and who's asking, for answers about RentCheck. Defaults to nothing switched on. */
    help?: HelpContext;
  },
): Promise<{ state: ChatState; reply: ChatReply }> {
  // A reply to "Which place do you mean?": answer the question it was asking about.
  if (state.about) {
    const { about, ...rest } = state;
    const offered = about.ids.map(id => listings.find(listing => listing.id === id)).filter((listing): listing is Listing => Boolean(listing));
    const picked = pickPlace(message, offered);
    if (picked) return { state: { ...rest, focus: picked.id }, reply: { kind: 'answer', text: answerAboutListing(about.question, picked), links: [], listing: picked } };
    state = rest;
  }
  const { pending } = state;
  const asked = pending?.asked ?? 'basis';
  const alertQuestion = state.alert && { kind: ALERT_QUESTION_KINDS[state.alert.asked], text: state.alert.reply.text.slice(0, 200) };
  // Only what an interpreter needs: the active filters, any pending question, and whether the last search matched.
  const context: InterpretContext = defined({
    knownAreas: knownAreas(listings),
    filters: pending ? pending.criteria : state.last,
    pendingQuestion: alertQuestion || (pending ? { kind: asked, text: QUESTIONS[asked].text, maxRent: pending.maxRent } : undefined),
    bedConfirmation: state.bedsCheck && { kind: state.bedsCheck.asked, beds: state.bedsCheck.parsed.beds },
    lastSearchHadMatches: state.last ? (state.lastMatches ?? 0) > 0 : undefined,
  });
  // The one listing "this", "it" and "here" mean: the open page, else the place last discussed.
  const focusId = pageListingId ?? state.focus;
  const alertDeps = { listings, shownIds: state.lastShown, account, savingEnabled, focusId, emailDelivery: Boolean(helpContext?.alertEmails), searchBasis: (pending ? pending.criteria : state.last)?.budget?.basis };
  const ownedIds = accountId ? listings.filter(listing => listing.owner_id === accountId).map(listing => listing.id) : undefined;
  // Read once by rules, before any interpreter: every rule-based step below uses this one reading.
  const local = await interpretLocally(message, context);

  // Answers to "Did you mean two bedrooms?" and "How many bedrooms?" go to the interpreter, which is
  // told the question. The same answer read by rules ("yes", "two", "yes, two bedrooms") backs it up,
  // so a reply the interpreter misreads still keeps the rest of the waiting search (area, budget).
  const check = state.bedsCheck;
  const askCount = () => ({ state: { ...state, bedsCheck: { ...check!, asked: 'count' as const } }, reply: { kind: 'question', text: BEDS_COUNT_QUESTION, options: [] } as ChatReply });
  const readAnswer = (reading: ParsedSearch): ParsedSearch | 'ask-count' | undefined => {
    if (!check) return undefined;
    // A count, alone or with the waiting search repeated back, answers the question.
    const changes = (reading.area !== undefined && reading.area !== check.parsed.area) || (reading.maxRent !== undefined && reading.maxRent !== check.parsed.maxRent);
    if (reading.beds && !changes && !reading.alert && !reading.reset) return { ...check.parsed, beds: reading.beds };
    if (reading.answer === 'yes' && check.asked === 'confirm') return check.parsed;
    if (reading.answer === 'yes' || reading.answer === 'no') return 'ask-count';
    return undefined;
  };
  const ruleReading = check ? readBedsAnswer(message) : {};
  const ruleAnswer = check ? readAnswer(ruleReading) : undefined;

  // Before any search: requests that aren't searches are answered by rules, without the interpreter
  // (so they never reach a model), and leave the search, its filters and any open question as they were.
  if (!ruleAnswer) {
    const routed = await answerOtherTopics(state, message, local, listings, helpContext ?? { signedIn: Boolean(account), email: account?.email ?? null, demo: false, alertEmails: false, aiSearch: false }, focusId, ownedIds);
    if (routed) return routed;
  }

  // Read by rules before any interpreter, so a model can't quietly change them: impossible amounts
  // ("-1200", "$50") are rejected, and a range ("$1,200-$1,500") searches up to its upper limit.
  const amounts = ruleAnswer ? {} : checkAmounts(message);
  if (amounts.invalid) {
    if (state.alert) {
      const turn = rejectAlertAmount(state.alert, amounts.invalid, alertDeps);
      return { state: { ...state, alert: turn.alert }, reply: turn.reply };
    }
    if (local.alert) {
      const turn = startAlert(local.alert, alertDeps, amounts.invalid);
      return { state: { ...withoutBedsCheck(state), pending: undefined, alert: turn.alert }, reply: turn.reply };
    }
    // Keep the rest of the search and ask for a budget that can be searched.
    const said = draftOf(local);
    const previous = pending ? draftFromCriteria(pending.criteria, pending.maxRent, pending.under) : state.last && draftFromCriteria(state.last);
    const builds = Boolean(previous) && (local.refine || (!said.area && !said.beds));
    const draft = withoutConflicts(builds ? { ...previous, ...said } : said, builds ? previous : undefined, said);
    const criteria = criteriaOf({ ...draft, maxRent: undefined, rentBasis: undefined });
    return {
      state: { last: state.last, lastMatches: state.lastMatches, lastShown: state.lastShown, pending: { criteria, asked: 'newBudget' } },
      reply: { kind: 'question', text: `${invalidAmountText(amounts.invalid, 'budget')} ${BUDGET_EXAMPLE}`, options: [] },
    };
  }
  // An answer to the budget question ("Rent per bed", "$1,000 total", "skip budget") is read by rules,
  // so a model can't turn it into something else; anything more goes to the interpreter.
  let parsed: ParsedSearch | undefined;
  if (pending && !state.alert && !check) {
    if (answersBudgetQuestion(local)) parsed = local;
  }
  // Price-drop alert requests and their questions are read by rules first, so setting one up and confirming it
  // never depends on Gemini being reachable. Anything the rules don't recognise as part of the alert goes to the interpreter.
  // An explicit alert request also ends a waiting bedroom question: it isn't an answer to it.
  if (!parsed && (!check || (local.alert && !ruleAnswer))) {
    if (state.alert) {
      // Repeating the open question means the rules didn't recognise the answer, so the interpreter gets a turn.
      const turn = continueAlert(state.alert, local, message, alertDeps);
      if (turn && turn.alert !== state.alert) return { state: { ...state, alert: turn.alert }, reply: turn.reply };
    } else if (local.alert) {
      const turn = startAlert(local.alert, alertDeps);
      return { state: { ...withoutBedsCheck(state), pending: undefined, alert: turn.alert }, reply: turn.reply };
    }
  }
  // A bedroom answer the rules already read doesn't fail with the interpreter; anything else does.
  if (!parsed) {
    try {
      parsed = await interpret(message, context);
    } catch (error) {
      if (!ruleAnswer) throw error;
      parsed = {};
    }
  }
  let confirmed = false;
  if (check) {
    // A count the message states beats a bare yes or no: "yes, two bedrooms" means exactly two.
    const readings = ruleReading.beds && !parsed.beds ? [ruleAnswer, readAnswer(parsed)] : [readAnswer(parsed), ruleAnswer];
    const answered = readings.find(item => item && item !== 'ask-count') ?? readings.find(Boolean);
    if (answered === 'ask-count') return askCount();
    if (answered) { parsed = answered; confirmed = true; }
    // Anything else drops the question and is read as a new message.
    state = withoutBedsCheck(state);
  }
  if (amounts.range && !parsed.alert && !parsed.reset) parsed = { ...parsed, maxRent: amounts.range.max };
  else if (parsed.maxRent !== undefined && !parsed.alert && saysUnder(message, parsed.maxRent)) parsed = { ...parsed, under: true };
  const note = amounts.range && !parsed.alert ? rangeNote(amounts.range.max) : '';
  const show = parsed.show;
  const run = (criteria: SearchCriteria) => {
    const reply = resultsReply(listings, criteria, show === 'cheapest');
    if (note && reply.kind === 'results') reply.text = `${note} ${reply.text}`;
    return { state: searchState(state, criteria, reply), reply };
  };
  if (parsed.reset) return { state: {}, reply: { kind: 'help', text: 'Starting fresh. What kind of place are you looking for?' } };

  // Price-drop alerts: answers to an open alert question first, then new alert requests.
  if (state.alert) {
    const turn = continueAlert(state.alert, parsed, message, alertDeps);
    if (turn) return { state: { ...state, alert: turn.alert }, reply: turn.reply };
    state = { ...state, alert: undefined };
  } else if (parsed.alert) {
    const turn = startAlert(parsed.alert, alertDeps);
    return { state: { ...state, pending: undefined, alert: turn.alert }, reply: turn.reply };
  }
  const said = draftOf(parsed);
  const help = { state, reply: { kind: 'help', text: parsed.reply ?? HELP } as ChatReply };

  // A bedroom count the message doesn't plainly state (a model reading "5 befroom") is confirmed first.
  // A count carried over from the active search isn't new, so it isn't asked about.
  if (!confirmed && said.beds && !mentionsBedrooms(message) && !sameBeds(said.beds, (pending ? pending.criteria : state.last)?.beds)) {
    return { state: { ...state, bedsCheck: { parsed, asked: 'confirm' } }, reply: { kind: 'question', text: `Did you mean ${bedsPhrase(said.beds)}?`, options: CONFIRM_OPTIONS } };
  }

  // Basic search (Gemini unavailable) can't tell what "my friend and I" means for bedrooms: ask, don't guess.
  if (parsed.basic && !confirmed && !said.beds && !said.roomsOnly && !mentionsBedrooms(message) && impliesSeveralPeople(message)
    && Object.keys(said).length && !(pending ? pending.criteria : state.last)?.beds) {
    return { state: { ...state, bedsCheck: { parsed, asked: 'count' } }, reply: { kind: 'question', text: BEDS_COUNT_QUESTION, options: [] } };
  }

  if (pending) {
    const ask = (asked: BudgetStep) => ({ state: { ...state, pending: { ...pending, asked } }, reply: QUESTIONS[asked] });
    if (parsed.answer === 'skip-budget') {
      const criteria = criteriaOf({ ...draftFromCriteria(pending.criteria), ...said, maxRent: undefined, rentBasis: undefined });
      return hasCriteria(criteria) ? run(criteria) : { state: { last: state.last, lastMatches: state.lastMatches }, reply: help.reply };
    }
    if (parsed.answer === 'change-budget') return ask('newBudget');
    if (parsed.answer === 'no') return ask('changeOrSkip');
    if (!Object.keys(said).length) return ask(asked);
  } else if (parsed.answer === 'no' && state.last && state.lastMatches === 0) {
    return { state, reply: { kind: 'question', text: NO_MATCH_FOLLOW_UP, options: [] } };
  } else if (!Object.keys(said).length && !parsed.show) return help;

  const previous = state.pending ? draftFromCriteria(state.pending.criteria, state.pending.maxRent, state.pending.under) : state.last && draftFromCriteria(state.last);
  // Answers to the budget question, explicit follow-ups, and messages that name neither an area nor
  // a bedroom count build on the previous search; anything else starts a new one.
  const builds = Boolean(previous) && (parsed.refine || (state.pending && said.rentBasis) || (!said.area && !said.beds));
  const draft: Draft = withoutConflicts(builds ? { ...previous, ...said } : said, builds ? previous : undefined, said);

  if (draft.maxRent !== undefined && !draft.rentBasis) {
    // For a studio or one-bedroom, total rent and rent per bed are the same amount.
    if (draft.beds?.max !== undefined && draft.beds.max <= 1) draft.rentBasis = 'total';
    else {
      const reply = note ? { ...QUESTIONS.basis, text: `${note.replace('I searched', 'I’ll search')} ${BUDGET_QUESTION}` } : QUESTIONS.basis;
      return { state: { last: state.last, lastMatches: state.lastMatches, lastShown: state.lastShown, pending: defined({ criteria: criteriaOf({ ...draft, maxRent: undefined }), maxRent: draft.maxRent, under: draft.under, asked: 'basis' as const }) }, reply };
    }
  }
  const criteria = criteriaOf(draft);
  if (!hasCriteria(criteria)) return help;
  return run(criteria);
}
