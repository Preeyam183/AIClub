import type { Listing } from '../types';
import { describeCriteria, hasCriteria, knownAreas, listingName, searchListings } from './rentalSearch';
import type { ListingMatch, SearchCriteria } from './rentalSearch';
import { interpretLocally, mentionsBedrooms, readBedCount, shortAnswer } from './searchInterpreter';
import type { InterpretContext, ParsedSearch, SearchInterpreter } from './searchInterpreter';
import { ALERT_QUESTION_KINDS, continueAlert, startAlert } from './priceAlerts';
import type { AlertAccount, AlertPreview, AlertState } from './priceAlerts';

export const BUDGET_QUESTION = 'Total rent or rent per bed?';
export const BUDGET_OPTIONS = ['Total rent', 'Rent per bed'];
export const CHANGE_OR_SKIP_QUESTION = 'Do you want to change the budget or skip it?';
export const CHANGE_OR_SKIP_OPTIONS = ['Change budget', 'Skip budget'];
export const NEW_BUDGET_QUESTION = 'What’s your new monthly budget? For example, “$1,000 per bed” or “$2,000 total.”';
export const RESULT_LIMIT = 8;
export const HELP = 'I can find places to rent by area, bedrooms and budget. Try “Studio near College Ave under $1,500.”';
export const NO_MATCH_FOLLOW_UP = 'Okay. Want to try a different area, a higher budget, or fewer filters?';
export const CONFIRM_OPTIONS = ['Yes', 'No'];
export const BEDS_COUNT_QUESTION = 'How many bedrooms do you want?';

const COUNT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
const countWord = (count: number) => COUNT_WORDS[count] ?? String(count);

/** "five bedrooms", "one bedroom", "three or more bedrooms", "a studio". */
export function bedsPhrase({ min, max }: NonNullable<SearchCriteria['beds']>): string {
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
  pending?: { criteria: SearchCriteria; maxRent: number; asked?: BudgetStep };
  /** Ids of the listings in the last results, for "this place". */
  lastShown?: string[];
  /** A price-drop alert being prepared. */
  alert?: AlertState;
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
  | { kind: 'alert-preview'; text: string; preview: AlertPreview };

type Draft = Omit<ParsedSearch, 'refine' | 'reset' | 'answer' | 'show'>;

const defined = <T extends object>(value: T) => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;

function draftOf(parsed: ParsedSearch): Draft {
  const { refine: _refine, reset: _reset, answer: _answer, show: _show, ...draft } = parsed;
  return defined(draft);
}

function draftFromCriteria({ budget, ...rest }: SearchCriteria, pendingRent?: number): Draft {
  return defined({ ...rest, maxRent: budget?.max ?? pendingRent, rentBasis: budget?.basis });
}

function criteriaOf({ maxRent, rentBasis, ...rest }: Draft): SearchCriteria {
  return defined({ ...rest, budget: maxRent !== undefined && rentBasis ? { max: maxRent, basis: rentBasis } : undefined });
}

function resultsReply(listings: Listing[], criteria: SearchCriteria, cheapestOnly = false): ChatReply {
  const { matches, roomOnlyExcluded } = searchListings(listings, criteria);
  const description = describeCriteria(criteria);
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

/**
 * One turn of the rental-search chat: interpret the message, ask whether a budget is total rent or
 * per bed when that matters, and otherwise return matching listings. Pure apart from the
 * interpreter, so the same flow works with a local or model-backed interpreter.
 */
export async function replyToRenter(
  state: ChatState,
  message: string,
  { listings, interpret = interpretLocally, account = null, savingEnabled = false }: { listings: Listing[]; interpret?: SearchInterpreter; account?: AlertAccount | null; savingEnabled?: boolean },
): Promise<{ state: ChatState; reply: ChatReply }> {
  // Answers to "Did you mean five bedrooms?" and "How many bedrooms?" are read here, without the
  // interpreter. Anything else drops the question and is read as a new message.
  let confirmed: ParsedSearch | undefined;
  if (state.bedsCheck) {
    const { bedsCheck: check, ...rest } = state;
    const answer = shortAnswer(message);
    const count = readBedCount(message);
    if (count) confirmed = { ...check.parsed, beds: count };
    else if (answer === 'yes' && check.asked === 'confirm') confirmed = check.parsed;
    else if (answer === 'yes' || answer === 'no') {
      return { state: { ...rest, bedsCheck: { ...check, asked: 'count' } }, reply: { kind: 'question', text: BEDS_COUNT_QUESTION, options: [] } };
    }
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
    lastSearchHadMatches: state.last ? (state.lastMatches ?? 0) > 0 : undefined,
  });
  const parsed = confirmed ?? await interpret(message, context);
  const run = (criteria: SearchCriteria) => {
    const reply = resultsReply(listings, criteria, parsed.show === 'cheapest');
    return { state: { last: criteria, lastMatches: reply.kind === 'results' ? reply.total : 0, lastShown: reply.kind === 'results' ? reply.matches.map(match => match.listing.id) : [] }, reply };
  };
  if (parsed.reset) return { state: {}, reply: { kind: 'help', text: 'Starting fresh. What kind of place are you looking for?' } };

  // Price-drop alerts: answers to an open alert question first, then new alert requests.
  const alertDeps = { listings, shownIds: state.lastShown, account, savingEnabled };
  if (state.alert) {
    const turn = continueAlert(state.alert, parsed, message, alertDeps);
    if (turn) return { state: { ...state, alert: turn.alert }, reply: turn.reply };
    state = { ...state, alert: undefined };
  } else if (parsed.alert) {
    const turn = startAlert(parsed.alert, alertDeps);
    return { state: { ...state, pending: undefined, alert: turn.alert }, reply: turn.reply };
  }
  const said = draftOf(parsed);
  const help = { state, reply: { kind: 'help', text: HELP } as ChatReply };

  // A bedroom count the message doesn't plainly state (a model reading "5 befroom") is confirmed first.
  // A count carried over from the active search isn't new, so it isn't asked about.
  if (!confirmed && said.beds && !mentionsBedrooms(message) && !sameBeds(said.beds, (pending ? pending.criteria : state.last)?.beds)) {
    return { state: { ...state, bedsCheck: { parsed, asked: 'confirm' } }, reply: { kind: 'question', text: `Did you mean ${bedsPhrase(said.beds)}?`, options: CONFIRM_OPTIONS } };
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

  const previous = state.pending ? draftFromCriteria(state.pending.criteria, state.pending.maxRent) : state.last && draftFromCriteria(state.last);
  // Answers to the budget question, explicit follow-ups, and messages that name neither an area nor
  // a bedroom count build on the previous search; anything else starts a new one.
  const builds = Boolean(previous) && (parsed.refine || (state.pending && said.rentBasis) || (!said.area && !said.beds));
  const draft: Draft = builds ? { ...previous, ...said } : said;

  if (draft.maxRent !== undefined && !draft.rentBasis) {
    // For a studio or one-bedroom, total rent and rent per bed are the same amount.
    if (draft.beds?.max !== undefined && draft.beds.max <= 1) draft.rentBasis = 'total';
    else return { state: { last: state.last, lastMatches: state.lastMatches, lastShown: state.lastShown, pending: { criteria: criteriaOf({ ...draft, maxRent: undefined }), maxRent: draft.maxRent, asked: 'basis' } }, reply: QUESTIONS.basis };
  }
  const criteria = criteriaOf(draft);
  if (!hasCriteria(criteria)) return help;
  return run(criteria);
}
