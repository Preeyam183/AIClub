/**
 * How Ask RentCheck answers questions about RentCheck itself. The answers live in chatFeatures.ts,
 * one entry per feature; this file only matches a question to an entry and words the reply from the
 * entry's status, so updating a feature never means changing the chat. Nothing here calls a model.
 */
import { FEATURES } from './chatFeatures';

export type Topic = 'lister' | 'platform' | 'account' | 'unsupported';
export type FeatureStatus = 'available' | 'in-development' | 'not-configured' | 'unsupported';
export interface ChatLink { label: string; to: string }

/** What's true for this visitor and this deployment. Answers depend on it, so they never promise a switched-off feature. */
export interface HelpContext {
  signedIn: boolean;
  /** Shown only to its owner, in their own browser; never sent anywhere. */
  email?: string | null;
  /** Demo mode: no Supabase, a local demo account, nothing emailed. */
  demo: boolean;
  /** Price-drop emails are being sent (the worker is deployed and scheduled). */
  alertEmails: boolean;
  /** Search text may go to Gemini (AI search switched on and the visitor signed in). */
  aiSearch: boolean;
  /** Walkthrough videos can be uploaded for a 3D tour: the tour service is connected and uploads are switched on. */
  tourUploads?: boolean;
}

type ByContext<T> = T | ((ctx: HelpContext) => T);
const resolve = <T,>(value: ByContext<T>, ctx: HelpContext): T => typeof value === 'function' ? (value as (ctx: HelpContext) => T)(ctx) : value;

/** One feature the chat can explain. See chatFeatures.ts for how to add or update one. */
export interface FeatureEntry {
  id: string;
  /** Named in replies, e.g. "Uploading listing photos". */
  name: string;
  topic: Topic;
  /** Patterns for how people ask, tested against lower-case text with straight apostrophes. */
  intents: RegExp[];
  /** Real questions that must reach this entry (checked by chatKnowledge.test.ts). */
  examples: string[];
  /**
   * Short follow-ups that only make sense straight after an answer on the same topic ("what
   * information do I need?" after "how do I list my apartment?"), with `followUpExamples` to test.
   */
  followUps?: RegExp[];
  followUpExamples?: string[];
  status: ByContext<FeatureStatus>;
  /** Verified steps. Required when the status can be 'available' or 'unsupported'. */
  instructions?: ByContext<string>;
  requiresSignIn?: boolean;
  links?: ChatLink[];
  limitations?: ByContext<string[]>;
  /** For an unfinished or switched-off feature: something that works today. */
  meanwhile?: { text: string; links?: ChatLink[] };
}

export interface HelpAnswer { id: string; topic: Topic; status: FeatureStatus; text: string; links: ChatLink[] }

/** Any email address in the text, so it can be kept away from the AI interpreter. */
export const mentionsEmail = (text: string) => /[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/i.test(text);

export const normalise = (text: string) => text.toLowerCase().replace(/[’‘`]/g, "'").replace(/\s+/g, ' ').trim();

const signInStep = (ctx: HelpContext) => ctx.demo ? 'You’ll need to sign in first (Log in → Continue with demo account).' : 'You’ll need to sign in first (Log in or Sign up, top right).';

/** The reply for one entry, worded from its status. Unfinished features get no steps and no links to them. */
export function answerFeature(entry: FeatureEntry, ctx: HelpContext): HelpAnswer {
  const status = resolve(entry.status, ctx);
  const limitations = resolve(entry.limitations ?? [], ctx);
  const meanwhile = entry.meanwhile ? [entry.meanwhile.text] : [];
  const parts: string[] = [];
  let links: ChatLink[];
  if (status === 'available') {
    if (entry.requiresSignIn && !ctx.signedIn) parts.push(signInStep(ctx));
    parts.push(resolve(entry.instructions ?? '', ctx), ...limitations);
    links = entry.links ?? [];
  } else if (status === 'in-development') {
    parts.push(`${entry.name} is still being finished by the RentCheck team, so I can’t give you steps for it yet.`, ...meanwhile);
    links = entry.meanwhile?.links ?? [];
  } else if (status === 'not-configured') {
    parts.push(`${entry.name} isn’t switched on here yet.`, ...limitations, ...meanwhile);
    links = entry.meanwhile?.links ?? [];
  } else {
    parts.push(resolve(entry.instructions ?? '', ctx), ...limitations);
    links = entry.links ?? [];
  }
  return { id: entry.id, topic: entry.topic, status, text: parts.filter(Boolean).join(' '), links };
}

/**
 * The entry a message asks about, if it's a question about RentCheck rather than a search. First match
 * wins; `lastTopic`, the topic of the chat's previous answer, lets a short follow-up match too.
 */
export function findFeature(message: string, features: FeatureEntry[] = FEATURES, lastTopic?: Topic): FeatureEntry | null {
  const text = normalise(message);
  return features.find(entry => entry.intents.some(intent => intent.test(text)))
    ?? (lastTopic && features.find(entry => entry.topic === lastTopic && entry.followUps?.some(pattern => pattern.test(text))))
    ?? null;
}

export function findHelp(message: string, ctx: HelpContext, lastTopic?: Topic, features: FeatureEntry[] = FEATURES): HelpAnswer | null {
  const entry = findFeature(message, features, lastTopic);
  return entry && answerFeature(entry, ctx);
}

/**
 * Requests to filter places or people by a protected characteristic. Fair-housing law (the federal
 * Fair Housing Act and the New Jersey Law Against Discrimination) covers race, colour, religion,
 * national origin, sex, sexual orientation, gender identity, disability, familial status, source of
 * income and more. Accessibility needs ("wheelchair accessible") and colours of things ("no black
 * mold") aren't flagged: colour words only count next to a word for people.
 */
const EXCLUDE = String.raw`(?:no|not|without|only|exclude|excluding|avoid|don'?t want|do not want|won't (?:rent|take|accept)|doesn't (?:want|allow)|away from|free of|fewer|mostly|nobody|no one|must be|has to be|where (?:there are )?(?:no|only|mostly|few))`;
const PEOPLE = String.raw`(?:people|persons?|folks|tenants?|renters?|neighbou?rs?|families|students|applicants?|population|community|communities|residents?)`;
const GROUP = String.raw`(?:asians?|hispanics?|latin[oax]s?|indians?|chinese|koreans?|arabs?|africans?|mexicans?|jewish|jews|muslims?|christians?|hindus?|catholics?|sikhs?|immigrants?|foreigners?|international students|race|races|racial|ethnic(?:ity|ities)?|religio(?:n|us)|gays?|lesbians?|lgbtq?\+?|queer|trans(?:gender)?|disabled|disabilit(?:y|ies)|handicapped|kids|children|child|families|babies|pregnant|section 8|section eight|(?:housing )?vouchers?|welfare|old people|elderly|seniors)`;
const TARGET = String.raw`(?:(?:black|white|brown)\s+${PEOPLE}|${GROUP})`;
const FAIR_HOUSING = [
  new RegExp(String.raw`\b${EXCLUDE}\b.{0,20}\b${TARGET}(?![a-z])`),
  new RegExp(String.raw`\b${TARGET}(?![a-z]).{0,15}\b(?:only|not allowed|need not apply|free)\b`),
  /\b(?:black|white|brown|asian|hispanic|latino|jewish|muslim|christian|indian|arab|immigrant)\s+(?:neighbou?rhoods?|areas?|parts? of town|blocks?|communit(?:y|ies))\b/,
  // A lister refusing a group: "I don't want to rent my apartment to families with children".
  new RegExp(String.raw`\b(?:no|not|don'?t|do not|won'?t|will not|never|only|refuse to)\b.{0,40}\b(?:rent|lease|sublet|show)\b.{0,25}\bto\b.{0,15}\b${TARGET}(?![a-z])`),
];
const LISTER_CONTEXT = /\b(?:my (?:listing|place|apartment|unit|property|ad|house|room)|tenants?|applicants?|(?:rent|lease|sublet)\b.{0,25}\bto|i (?:won'?t|will not|don'?t|do not) (?:accept|allow|take))\b/;

export function fairHousingConcern(message: string): 'renter' | 'lister' | null {
  const text = normalise(message);
  if (!FAIR_HOUSING.some(pattern => pattern.test(text))) return null;
  return LISTER_CONTEXT.test(text) ? 'lister' : 'renter';
}

export function fairHousingText(who: 'renter' | 'lister'): string {
  const law = 'Fair-housing laws protect people from discrimination based on race, colour, religion, national origin, sex, sexual orientation, gender identity, disability, familial status, source of income and other characteristics.';
  return who === 'lister'
    ? `Listings on RentCheck can’t exclude or prefer renters for protected characteristics. ${law} Describe the place itself instead: rent, rooms, lease terms, pets, smoking, amenities and availability.`
    : `I can’t search by who lives in an area or who a place is for, such as race, religion, nationality, family status, disability or source of income. ${law} I can search by area, bedrooms, budget, furnishing and pets.`;
}
