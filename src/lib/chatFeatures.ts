import type { FeatureEntry } from './chatKnowledge';

/** Every page the chat links to; chatKnowledge.test.ts checks each against the app's routes. */
export const ROUTES = {
  browse: '/', properties: '/?view=list', newListing: '/listings/new', myListings: '/my-listings', saved: '/saved', alerts: '/saved#price-alerts',
  check: '/check', sources: '/sources', sampleTour: '/sample-tour',
} as const;

/**
 * What Ask RentCheck can tell people about RentCheck's features. One entry per feature; edit an entry
 * when the feature changes, without touching the chat's logic. Nothing here is sent to an AI model.
 *
 * - `intents`: patterns for the ways people ask (lower-case text, curly quotes straightened).
 *   `examples`: real questions that must reach this entry; chatKnowledge.test.ts checks each one.
 * - `status`: 'available' (instructions are shown), 'in-development' (the question is recognised,
 *   but no instructions or links are given), 'not-configured' (built but switched off here) or
 *   'unsupported' (RentCheck doesn't do this; `instructions` says what to do instead).
 *   A function can decide from the HelpContext (demo mode, signed in, what's switched on).
 * - `instructions`: verified steps, naming only buttons and pages that exist. Required unless the
 *   status is 'in-development'.
 * - `requiresSignIn`: adds "first sign in" for signed-out visitors.
 * - `links`: pages to open; only shown when the feature is available.
 * - `limitations`: known limits, said after the instructions.
 * - `meanwhile`: for unfinished or switched-off features, something that works today, with optional links.
 *
 * Order matters: the first matching entry answers, so put specific entries before general ones.
 * When a teammate finishes a feature: set its status to 'available', write the instructions from the
 * finished page, add its links and examples, and run `npx vitest run src/lib/chatKnowledge.test.ts`.
 */

const VERB = String.raw`(?:list|post|advertise|rent\s+out|put\s+up|publish|add|create)`;
const PLACE = String.raw`(?:place|apartment|apt|room|house|home|unit|property|condo|studio|listing|bedroom|space)`;

export const FEATURES: FeatureEntry[] = [
  // ─── Listers ────────────────────────────────────────────────────────────────
  {
    id: 'lister-sublease', name: 'Posting a sublease', topic: 'lister', status: 'in-development', requiresSignIn: true,
    intents: [new RegExp(String.raw`\b(?:${VERB}|offer|sublet)\b.{0,25}\bsub-?(?:lease|let)\b|\bsub-?(?:let|lease)\s+(?:my|our)\b`)],
    examples: ['How do I post a sublease?', 'I want to sublet my apartment for the summer'],
    meanwhile: { text: 'Listings you’ve already posted can be managed in My listings.', links: [{ label: 'My listings', to: ROUTES.myListings }] },
  },
  {
    id: 'lister-info', name: 'The listing form', topic: 'lister', status: 'in-development', requiresSignIn: true,
    intents: [/\b(?:what|which)\b.{0,20}\b(?:info(?:rmation)?|details|fields|do i need|need to (?:provide|give|fill))\b.{0,30}\b(?:list|post|listing|publish)|\brequired fields\b|\bwhat do i need to (?:list|post)/],
    examples: ['What information do I need to provide to list my place?', 'What do I need to post a listing?'],
    followUps: [/^(?:and )?what (?:info(?:rmation)?|details|do i need)\b/, /\bwhat (?:do i|should i) (?:need to )?(?:provide|include|fill in|enter)\b/],
    followUpExamples: ['What information do I need to provide?'],
  },
  {
    id: 'lister-photos', name: 'Uploading listing photos', topic: 'lister', status: 'in-development', requiresSignIn: true,
    intents: [/\b(?:upload|add|change|replace|attach|remove|delete|how many)\b.{0,25}\b(?:photos?|photographs?|pictures?|pics|images?)\b|\b(?:photos?|photographs?|pictures?|images?)\b.{0,20}\b(?:size|format|limit|upload)/],
    examples: ['How do I upload photographs?', 'How many photos can I add?'],
    followUps: [/^(?:and |what about |how about )?(?:the )?(?:photos?|photographs?|pictures?)\??$/], followUpExamples: ['What about photos?'],
  },
  {
    id: 'lister-tour', name: 'Adding a 3D tour to a listing', topic: 'lister', status: 'in-development', requiresSignIn: true,
    intents: [/\b(?:add|upload|create|make|put|attach|include)\b.{0,25}\b(?:3d|virtual|walk-?through)\b|\bwalk-?through video\b|\b(?:3d|virtual) tour\b.{0,25}\b(?:my|to my) (?:listing|place|apartment)/],
    examples: ['How do I add a 3D tour?', 'Can I upload a walkthrough video?'],
    meanwhile: { text: 'You can see what a tour looks like in the sample tour.', links: [{ label: 'Sample tour', to: ROUTES.sampleTour }] },
  },
  {
    id: 'lister-price', name: 'Changing your rent', topic: 'lister', status: 'available', requiresSignIn: true,
    intents: [/\b(?:change|update|lower|raise|reduce|edit|adjust|increase|decrease|drop)\b.{0,20}\b(?:my|the|our)\s+(?:(?:listing'?s?|place'?s?|apartment'?s?)\s+)?(?:rent|price|rental price|asking (?:price|rent))\b/],
    examples: ['How do I change my rental price?', 'I want to lower the rent on my listing'],
    instructions: 'Go to My listings and choose Edit on the listing, then change the rent and save.',
    limitations: ctx => ['I can’t change listings from the chat.', ...(ctx.alertEmails ? ['Renters watching it get an email if the new rent falls below their alert price.'] : [])],
    links: [{ label: 'My listings', to: ROUTES.myListings }],
  },
  {
    id: 'lister-remove', name: 'Unpublishing or deleting a listing', topic: 'lister', status: 'available', requiresSignIn: true,
    intents: [/\b(?:remove|delete|unpublish|take (?:it )?down|hide|deactivate|unlist|pause|close)\b.{0,25}\b(?:my|the|our)\s+(?:listing|post|place|apartment|ad|property)\b|\bmark(?:ed)? (?:it |my (?:listing|place) )?(?:as )?rented\b|\bmake (?:it|my listing) available again\b/],
    examples: ['How do I remove or unpublish my listing?', 'How do I take down my listing?', 'mark my place as rented'],
    instructions: 'In My listings, Mark rented hides the listing from renters and Make available brings it back. Delete removes it for good, after you confirm.',
    limitations: ['I can’t change listings from the chat.'],
    links: [{ label: 'My listings', to: ROUTES.myListings }],
  },
  {
    id: 'lister-edit', name: 'Editing a listing', topic: 'lister', status: 'available', requiresSignIn: true,
    intents: [/\b(?:edit|update|change|fix|modify|correct)\b.{0,20}\b(?:my|the|our)\s+(?:listing|post|description|title|amenities|address|availability|dates?)\b/],
    examples: ['How do I edit my listing?', 'I need to update my listing description'],
    instructions: 'Open My listings and choose Edit, or open your listing and choose Edit your listing. Make your changes, then Save changes.',
    limitations: ['I can’t edit listings from the chat.'],
    links: [{ label: 'My listings', to: ROUTES.myListings }],
  },
  {
    id: 'lister-inquiries', name: 'Renters’ messages', topic: 'lister', status: 'available', requiresSignIn: true,
    intents: [/\b(?:inquir(?:y|ies)|who (?:contacted|messaged) me|messages? from (?:renters|tenants)|reply to (?:renters|tenants|inquiries))\b/],
    examples: ['Where do I see inquiries?', 'How do I reply to renters?'],
    instructions: 'Messages from renters appear in My listings under Your inquiries, with their email so you can reply directly. New ones also show under the Notifications bell at the top.',
    links: [{ label: 'My listings', to: ROUTES.myListings }],
  },
  {
    id: 'lister-list', name: 'Listing a place', topic: 'lister', status: 'in-development', requiresSignIn: true,
    intents: [new RegExp(String.raw`\b${VERB}\b.{0,30}\b(?:my|a|an|our)\b.{0,20}\b${PLACE}\b|\bi(?:'m| am) a (?:landlord|lister|property (?:owner|manager)|host)\b|\b(?:become|be) a (?:lister|host|landlord)\b|\bfind (?:a )?(?:tenants?|renters?|subtenants?)\b`)],
    examples: ['How do I list my apartment?', 'I’m a landlord, how does this work for me?', 'Can I post my room here?'],
    meanwhile: { text: 'Listings you’ve already posted can be managed in My listings.', links: [{ label: 'My listings', to: ROUTES.myListings }] },
  },

  // ─── Accounts ───────────────────────────────────────────────────────────────
  {
    id: 'account-password', name: 'Passwords', topic: 'account', status: 'available',
    intents: [/\bpass ?words?\b/], examples: ['I forgot my password', 'How do I reset my password?'],
    instructions: ctx => ctx.demo ? 'This demo uses a local demo account, so there’s no password: choose Log in → Continue with demo account.'
      : 'RentCheck doesn’t use passwords. You sign in with a link we email you (it expires in an hour), or with Google when that’s switched on.',
  },
  {
    id: 'account-google', name: 'Google sign-in', topic: 'account', status: ctx => ctx.demo ? 'not-configured' : 'available',
    intents: [/\bgoogle\b/], examples: ['Can I log in with Google?', 'sign up with google'],
    instructions: 'Choose Log in, then Sign in with Google (or Sign up, then Sign up with Google).',
    limitations: ctx => ctx.demo ? ['This demo uses a local demo account instead.'] : ['If Google sign-in doesn’t work for your account, use an emailed link instead.'],
  },
  {
    id: 'account-link-problem', name: 'Sign-in links', topic: 'account', status: 'available',
    intents: [/\b(?:didn'?t|did not|never|haven'?t|have not|not|no)\b.{0,12}\b(?:get|got|receive|received|arrive|come)\b.{0,20}\b(?:email|link|code|message)\b|\b(?:link|code)\b.{0,20}\b(?:expired|not working|doesn'?t work|isn'?t working|invalid|broken|used)\b|\bexpired link\b/],
    examples: ['I didn’t get the sign-in email', 'my login link expired'],
    instructions: ctx => ctx.demo ? 'Nothing is emailed in this demo. Choose Log in → Continue with demo account.'
      : 'Check your spam folder and the spelling of your address. Links expire after an hour and work once, so request a new one from Log in, and open it in the same browser you started in (that’s also where a waiting price-drop alert is kept).',
  },
  {
    id: 'account-sign-out', name: 'Signing out', topic: 'account', status: 'available',
    intents: [/\b(?:sign|log) ?out\b/], examples: ['How do I log out?'],
    instructions: ctx => ctx.signedIn ? 'Open the account menu (your email, at the top right) and choose Sign out. Signing out also clears this chat.' : 'You’re not signed in right now.',
  },
  {
    id: 'account-change', name: 'Changing your email or deleting your account', topic: 'account', status: 'unsupported',
    intents: [/\b(?:change|update) (?:my )?(?:email|e-mail|address on my account)\b|\b(?:delete|close|remove|deactivate) (?:my )?account\b/],
    examples: ['How do I change my email?', 'delete my account'],
    instructions: 'RentCheck doesn’t have a page for changing your email or deleting your account yet. Ask the RentCheck team to do it for you.',
  },
  {
    id: 'account-who', name: 'Your account', topic: 'account', status: 'available',
    intents: [/\bam i (?:signed|logged) in\b|\bwhich (?:account|email)\b.{0,20}\b(?:signed|logged|using|am i)\b|\bwho am i\b/],
    examples: ['Am I signed in?'],
    instructions: ctx => ctx.signedIn ? `You’re signed in${ctx.email ? ` as ${ctx.email}` : ''}.` : 'You’re not signed in. Choose Log in or Sign up at the top right.',
  },
  {
    id: 'account-verify', name: 'Email verification', topic: 'account', status: 'available',
    intents: [/\b(?:verify|verified|verification|confirm|confirmation)\b.{0,15}\b(?:my )?(?:email|e-mail|address|account)\b/],
    examples: ['How do I verify my email?'],
    instructions: ctx => ctx.demo ? 'The demo account doesn’t need verifying.' : 'Opening the link we email you confirms your address. Price-drop alerts are only sent to a confirmed address, and Google sign-in counts as confirmed.',
  },
  {
    id: 'account-sign-up', name: 'Creating an account', topic: 'account', status: 'available',
    intents: [/\b(?:sign ?up|create (?:an |my |a )?account|register|make (?:an )?account|new account|open an account)\b/],
    examples: ['How do I create an account?', 'how do i sign up'],
    instructions: ctx => ctx.demo ? 'This is a demo: choose Log in → Continue with demo account. Nothing is emailed.'
      : 'Choose Sign up at the top right, enter your email and open the confirmation link we send (it expires in an hour). Or choose Sign up with Google when it’s switched on. There’s no password.',
  },
  {
    id: 'account-log-in', name: 'Logging in', topic: 'account', status: 'available',
    intents: [/\b(?:log ?in|sign ?in|login|signin)\b/], examples: ['How do I log in?', 'how do I sign in with my email'],
    instructions: ctx => ctx.signedIn ? `You’re already signed in${ctx.email ? ` as ${ctx.email}` : ''}.` : ctx.demo ? 'Choose Log in → Continue with demo account. Demo changes stay in this browser.'
      : 'Choose Log in at the top right and enter your email; we’ll send a link that signs you in (no password). If there’s no account for that email, you can create one from the same screen.',
  },
  {
    id: 'account-privacy', name: 'Privacy', topic: 'account', status: 'available',
    intents: [/\b(?:privacy|my (?:data|information|info)|personal (?:data|information)|what do you (?:store|keep|save|share|collect)|share my (?:email|data))\b/],
    examples: ['What do you do with my data?', 'Do you share my email?'],
    instructions: ctx => `RentCheck uses your email to sign you in and, if you save a price-drop alert, to email you about it. ${ctx.aiSearch
      ? 'Because AI search is on, the text of a search may be sent to Google Gemini to understand it; email addresses are never sent, and phone numbers are removed first. '
      : 'Search messages aren’t sent to an AI service right now. '}Questions about RentCheck and listings, and anything with your email in it, are answered without AI. An alert you start before signing in is kept in this browser for an hour, without your email address.`,
  },

  // ─── Renters and the platform ──────────────────────────────────────────────
  {
    id: 'platform-notifications', name: 'Notifications', topic: 'platform', status: 'available', requiresSignIn: true,
    // Questions about the bell itself; anything about price-drop alerts goes to the entry below.
    intents: [/^(?!.*\b(?:price|alerts?|e-?mails?|drops?)\b).*\b(?:notifications?|the bell|bell icon)\b/],
    examples: ['where are my notifications', 'what does the bell show?'],
    instructions: 'The Notifications bell at the top shows new messages from renters on your listings and the price-drop alerts you’re watching.',
    links: [{ label: 'My listings', to: ROUTES.myListings }, { label: 'Your alerts', to: ROUTES.alerts }],
  },
  {
    id: 'platform-browse', name: 'Browsing listings', topic: 'platform', status: 'available',
    intents: [/\bmap (?:view|search)\b|\b(?:list|grid) view\b|\bproperties (?:page|view|tab|list)\b|\bsee (?:the )?(?:listings|places) on a map\b|\bhow (?:do i|can i|to) (?:browse|search|look) (?:for |through )?(?:places|listings|apartments|rentals|housing)\b/],
    examples: ['How do I browse listings?', 'where is the map view?', 'is there a list view'],
    instructions: 'Map search shows places on a map and Properties shows them as a list; both are in the sidebar. The search box at the top (⌘K) finds streets, areas, campuses or sources. You can also tell me what you want, like “2 bedrooms near College Ave up to $1,200 per bed”.',
    links: [{ label: 'Map search', to: ROUTES.browse }, { label: 'Properties', to: ROUTES.properties }],
  },
  {
    id: 'platform-alerts', name: 'Price-drop alerts', topic: 'platform', status: 'available',
    intents: [/\b(?:price[- ]?drop|price alerts?|rent alerts?|my alerts?|alerts?|notifications?)\b.{0,40}\b(?:how|work|manage|turn off|stop|cancel|delete|remove|see|view|where|list|unsubscribe|change)\b|\b(?:how|where|what)\b.{0,30}\b(?:price[- ]?drop|price alerts?|alerts?|notifications?)\b|\bunsubscribe\b/],
    examples: ['How do price-drop alerts work?', 'How do I turn off my alerts?', 'how do I stop price drop notifications'],
    instructions: 'Ask me something like “email me if 42 Maple Street drops below $1,800” to set one up. You confirm your email, then save it yourself; nothing is set until you do. Your alerts are under Saved → Price-drop alerts, where you can turn each one off.',
    limitations: ctx => ['Alerts work for places posted on RentCheck; listings from other sites can’t be watched.', ...(ctx.alertEmails ? [] : ['Email delivery isn’t switched on yet, so saved alerts don’t send anything for now.'])],
    links: [{ label: 'Your alerts', to: ROUTES.alerts }],
  },
  {
    id: 'platform-saving', name: 'Saving places', topic: 'platform', status: 'available', requiresSignIn: true,
    intents: [/\b(?:save|saving|favou?rite|bookmark|shortlist|heart)\b.{0,30}\b(?:places?|listings?|apartments?|propert(?:y|ies)|homes?|it|them|for later)\b|\bsaved (?:places|listings|page)\b|\bwhere (?:are|is) (?:my )?saved\b/],
    examples: ['How do I save properties?', 'where are my saved places'],
    instructions: 'Tap the heart on a listing card, or choose Save place on a listing posted on RentCheck. Your saved places are on the Saved page.',
    limitations: ['Listings from other sites can’t be saved here; bookmark their source page instead.'],
    links: [{ label: 'Saved', to: ROUTES.saved }],
  },
  {
    id: 'platform-posted-vs-imported', name: 'Posted and imported listings', topic: 'platform', status: 'available',
    intents: [/\b(?:imported|posted on rentcheck|other sites?|outside listings?|market listings?|external listings?)\b|\bdifference between\b.{0,40}\blistings?\b|\bwhere do (?:the )?listings come from\b/],
    examples: ['What’s the difference between RentCheck-posted and imported listings?', 'where do the listings come from'],
    instructions: 'There are two kinds of listings. Places posted on RentCheck by their owners open on RentCheck, can be saved, contacted through RentCheck and watched with price-drop alerts. Listings collected from landlord sites, Rutgers directories and listing sites link to their source, show the date their price was checked and a source tier, and are contacted on the source site.',
    links: [{ label: 'Trust tiers', to: ROUTES.sources }],
  },
  {
    id: 'platform-trust', name: 'Listing sources and scams', topic: 'platform', status: 'available',
    intents: [/\b(?:scams?|scammers?|fraud(?:ulent)?|legit(?:imate)?|trust(?:worthy)?|reliable|verified listings?|source tiers?|fake (?:listings?|landlords?|ads?|posts?))\b/],
    examples: ['How do I avoid scams?', 'what are the source tiers', 'how do I spot a fake listing?'],
    instructions: 'Each listing collected from another site has a source tier showing how much to trust it, explained on Trust tiers (in the sidebar). Places posted directly on RentCheck aren’t verified. Either way: see a place in person, and never pay a deposit by Zelle, wire or gift card before signing a lease.',
    links: [{ label: 'Trust tiers', to: ROUTES.sources }],
  },
  {
    id: 'platform-check-price', name: 'Checking a price', topic: 'platform', status: 'available',
    intents: [/\bcheck (?:a |the |my |this |if (?:a |the |my )?)?(?:rental |rent )?(?:price|rent)\b|\bcheck (?:if|whether) (?:a |the |my )?rent\b|\bprice check\b|\bfair (?:price|rent)\b|\b(?:is|was) (?:\$?\d[\d,]*|this|that|the rent|a rent|my rent) .{0,25}\b(?:fair|a good deal|overpriced|too (?:much|high))\b|\bcompare (?:a |my )?(?:price|rent)\b/],
    examples: ['How do I check if a rent is fair?', 'Is $1,400 for a studio a fair price?', 'How do I check a rental price?'],
    instructions: 'Use Check a price: enter the monthly rent, whether it’s for the whole place or per bed, the area and bedrooms, and it compares it with similar listings near Rutgers–New Brunswick. You can also ask me “is 42 Maple Street a fair price?” about a specific listing.',
    links: [{ label: 'Check a price', to: ROUTES.check }],
  },
  {
    id: 'platform-tours', name: '3D tours', topic: 'platform', status: 'available',
    intents: [/\b(?:3d|virtual) tours?\b|\btours?\b.{0,20}\b(?:work|mean|what|how)\b|\bwhat (?:is|are) (?:a |the )?tours?\b|\bwalk-?through\b/],
    examples: ['What are 3D tours?', 'how do the tours work'],
    instructions: 'Some listings have a 3D tour. On those, open the tour and use Ask about this place for room sizes and whether furniture fits; the answers come from the tour’s measurements. The sample tour (3D tour in the sidebar) shows how it works.',
    limitations: ctx => [ctx.demo ? 'Ask about this place isn’t connected in this demo.' : 'Ask about this place needs you to be logged in.'],
    links: [{ label: 'Sample tour', to: ROUTES.sampleTour }],
  },
  {
    id: 'privacy-owner-details', name: 'Owners’ contact details', topic: 'platform', status: 'available',
    intents: [/\b(?:phone|number|email|e-mail|contact (?:info|information|details)|home address|full name|who is)\b.{0,25}\b(?:owner|landlord|lister|host|poster)s?\b|\b(?:owner|landlord|lister|host|poster)(?:'s|s)?\b.{0,20}\b(?:phone|number|email|e-mail|contact (?:info|information|details))\b/],
    examples: ['What’s the landlord’s phone number for 42 Maple Street?', 'give me the owner’s email'],
    instructions: 'RentCheck doesn’t share owners’ email addresses or phone numbers. Use Contact the owner on a place posted on RentCheck; the owner replies to you by email. For a listing from another site, use its source page.',
  },
  {
    id: 'platform-contact', name: 'Contacting an owner', topic: 'platform', status: 'available', requiresSignIn: true,
    intents: [/\b(?:contact|message|email|reach|call|text|talk to)\b.{0,20}\b(?:the |an? )?(?:owner|landlord|lister|host|agent|property manager|poster)s?\b/],
    examples: ['How do I contact a landlord?', 'can I message the owner'],
    instructions: 'On a place posted on RentCheck, use Contact the owner on its page; the owner sees your message in My listings and replies by email. For a listing from another site, contact them through its source page.',
    limitations: ['RentCheck doesn’t share owners’ email addresses or phone numbers.'],
  },
  {
    id: 'platform-coverage', name: 'Where RentCheck covers', topic: 'platform', status: 'available',
    intents: [/\b(?:what|which) (?:areas?|locations?|towns?|cities|campuses|neighbou?rhoods)\b|\bwhere (?:do you|does rentcheck|can i) (?:cover|have|operate|work|search|look)\b|\bdo you (?:cover|have (?:listings|places) in|work in)\b|\bcoverage\b/],
    examples: ['What locations does it cover?', 'Do you have listings in Newark?'],
    instructions: 'RentCheck covers New Brunswick and the area around the Rutgers–New Brunswick campuses (College Ave, Busch, Livingston and Cook/Douglass).',
  },
  {
    id: 'platform-how', name: 'How RentCheck works', topic: 'platform', status: 'available',
    intents: [/\bhow (?:does|do) (?:rent ?check|this (?:site|app|website|work)|the (?:site|app|marketplace)|it all) work\b|\bhow (?:does|do) (?:the )?marketplace\b/],
    examples: ['How does the marketplace work?', 'how does rentcheck work'],
    instructions: 'Renters search places posted on RentCheck together with listings collected from other sites, check whether a rent is fair, save favorites and contact owners. Listers post places and manage them, and read renters’ messages, in My listings. RentCheck covers New Brunswick and the Rutgers–New Brunswick campuses.',
    links: [{ label: 'Map search', to: ROUTES.browse }, { label: 'Check a price', to: ROUTES.check }],
  },
  {
    id: 'platform-what', name: 'What RentCheck is', topic: 'platform', status: 'available',
    intents: [/\bwhat(?:'s| is)\s+(?:rent ?check|this (?:site|app|website|place))\b|\babout rent ?check\b|\bwhat (?:does|can) rent ?check do\b|\bwhat can (?:you|i) (?:do|ask)\b|\bhow can you help\b|^(?:help|menu|options)[.!?]*$/],
    examples: ['What is RentCheck?', 'what can you do', 'help'],
    instructions: 'RentCheck is a rental marketplace for students and renters near Rutgers–New Brunswick, with tools to check whether a rent is fair and where a listing comes from. I can find places by area, bedrooms and budget; answer questions about a listing (price, location, pets, furnishing, availability); help with posting and managing a listing and with signing in; and set up price-drop alerts.',
    links: [{ label: 'Map search', to: ROUTES.browse }, { label: 'Check a price', to: ROUTES.check }],
  },

  // ─── Things RentCheck doesn't do ───────────────────────────────────────────
  {
    id: 'unsupported-apply', name: 'Applications, viewings, leases and payments', topic: 'unsupported', status: 'unsupported',
    intents: [/\b(?:apply|application|sign (?:a|the) lease|pay (?:my |the )?(?:rent|deposit)|security deposit|book (?:a )?(?:viewing|tour|showing|visit)|schedule (?:a )?(?:viewing|showing|visit|tour))\b/],
    examples: ['Can I apply for 42 Maple Street here?', 'how do I pay the deposit'],
    instructions: 'RentCheck doesn’t handle applications, viewings, leases or payments. Contact the owner (or the source site) to arrange a viewing and lease, and never pay a deposit by Zelle, wire or gift card before you’ve seen the place and signed a lease.',
  },
  {
    id: 'unsupported-roommates', name: 'Roommate matching', topic: 'unsupported', status: 'unsupported',
    intents: [/\b(?:find|match|looking for|need)\b.{0,15}\broommates?\b/], examples: ['Can you find me a roommate?'],
    instructions: 'RentCheck doesn’t match roommates. I can find rooms in shared places, though: try “a room near College Ave under $900”.',
  },
  {
    id: 'unsupported-legal', name: 'Legal advice', topic: 'unsupported', status: 'unsupported',
    intents: [/\b(?:evict(?:ion|ed)?|sue|lawyer|legal advice|my rights|tenant rights|break (?:my|the) lease)\b/], examples: ['Can my landlord evict me?'],
    instructions: 'I can’t give legal advice. Rutgers students can contact Rutgers Student Legal Services, and New Jersey publishes a “Truth in Renting” guide to tenants’ rights.',
  },
  {
    id: 'unsupported-off-topic', name: 'Other topics', topic: 'unsupported', status: 'unsupported',
    intents: [/\b(?:weather|jokes?|poem|essay|homework|recipe|news|stocks?|bitcoin|crypto|sports?|movies?|songs?|lyrics|translate|write (?:me )?(?:code|a program)|calculus|algebra)\b/],
    examples: ['What’s the weather tomorrow?', 'tell me a joke'],
    instructions: 'That’s outside what I can help with. I can find places by area, bedrooms and budget, answer questions about a listing, help with listings and signing in, and set up price-drop alerts.',
  },
];
