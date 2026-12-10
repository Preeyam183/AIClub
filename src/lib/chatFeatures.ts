import type { FeatureEntry } from './chatKnowledge';

/** Every page the chat links to; chatKnowledge.test.ts checks each against the app's routes. */
export const ROUTES = {
  browse: '/', properties: '/?view=list', newListing: '/listings/new', myListings: '/my-listings', saved: '/saved', alerts: '/saved#price-alerts',
  check: '/check', sources: '/sources', sampleTour: '/sample-tour', tourStudio: '/tour-studio',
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
  // ─── Tours: how the two kinds differ (before the entries that mention either) ─
  {
    id: 'platform-tour-difference', name: '360° tours and 3D tours', topic: 'platform', status: 'available',
    intents: [/\b(?:difference|different|differ|compare|versus|vs\.?)\b.{0,40}\b(?:360|3d|tours?|tour studio)\b.{0,40}\b(?:360|3d|tours?|measured)\b|\b(?:360|tour studio)\b.{0,25}\b(?:vs\.?|versus|or|and)\b.{0,15}\b3d\b|\b3d\b.{0,25}\b(?:vs\.?|versus|or)\b.{0,15}\b360\b|\bmeasured (?:3d )?tours?\b/],
    examples: ['What’s the difference between a 360 tour and a 3D tour?', '360 vs 3D tour', 'How is Tour studio different from the 3D tour?', 'What is a measured 3D tour?'],
    followUps: [/^(?:and )?which (?:one )?(?:is|are) (?:better|more|easier|measured)\b/, /^(?:and )?(?:can|does) (?:the )?(?:360|3d)\b.{0,30}\b(?:measure|sizes?|ask)\b/],
    followUpExamples: ['Which one is better?', 'Can the 360 measure rooms?'],
    instructions: 'A 360° tour is a set of panoramas, one per room, made in Tour studio from short phone videos; you look around from each spot and use arrows to move between rooms. A measured 3D tour is a 3D model made from one uploaded walkthrough video; you orbit, pan and zoom it, and the Ask about this place box can answer room-size questions from its measurements, when it has them. They’re separate: a listing can have either or both.',
    limitations: ['Today’s uploaded 3D models can have unverified scale, so I may not be able to measure them.', 'Tour studio saves to your browser only.'],
    links: [{ label: 'Tour studio', to: ROUTES.tourStudio }, { label: 'Sample 3D tour', to: ROUTES.sampleTour }],
  },
  // ─── Listers ────────────────────────────────────────────────────────────────
  {
    id: 'lister-sublease', name: 'Posting a sublease', topic: 'lister', status: 'available', requiresSignIn: true,
    intents: [new RegExp(String.raw`\b(?:${VERB}|offer|sublet)\b.{0,25}\bsub-?(?:lease|let)\b|\bsub-?(?:let|lease)\s+(?:my|our)\b|\bsub-?(?:lease|let)\b.{0,20}\b(?:listing|form|post)\b`)],
    examples: ['How do I post a sublease?', 'I want to sublet my apartment for the summer', 'Can I create a sublease listing?'],
    followUps: [/^(?:and |what about |how about )?(?:a )?sub-?(?:lease|let)s?\??$/], followUpExamples: ['What about a sublease?'],
    instructions: 'Subleases use the same form as any listing: choose List a place (the + at the top), then set Listing type to Sublease. The form’s hint says Sublease means taking over a tenant’s place. Give the rent, address, rooms, the dates it’s available from (and until, if it ends) and at least one photo, then Publish your place.',
    limitations: ['I can’t check that you’re allowed to sublet; get your landlord’s permission first.', 'I can’t create listings from the chat.'],
    links: [{ label: 'List a place', to: ROUTES.newListing }],
  },
  {
    id: 'lister-info', name: 'The listing form', topic: 'lister', status: 'available', requiresSignIn: true,
    intents: [/\b(?:what|which)\b.{0,20}\b(?:info(?:rmation)?|details|fields|do i need|need to (?:provide|give|fill))\b.{0,30}\b(?:list|post|listing|publish)|\brequired fields\b|\bwhat do i need to (?:list|post)|\bwhat(?:'s| is) (?:required|needed) (?:to|for) (?:a )?(?:list|post|listing)/],
    examples: ['What information do I need to provide to list my place?', 'What do I need to post a listing?', 'What are the required fields for a listing?'],
    followUps: [/^(?:and )?what (?:info(?:rmation)?|details|do i need)\b/, /\bwhat (?:do i|should i) (?:need to )?(?:provide|include|fill in|enter)\b/, /^(?:and )?(?:is|are) (?:anything|there anything) (?:else|optional)\b/],
    followUpExamples: ['What information do I need to provide?', 'Is anything optional?'],
    instructions: 'The form asks for: a title (at least 5 characters), the listing type (Lease, Sublease or Rental), the monthly rent in whole dollars ($1 to $100,000; for a room, the rent for that one room), a description of at least 30 characters, the street address, city and state, bedrooms (Studio or a number), bathrooms, floor area in square feet, the date it’s available from, your display name, and at least one photo. Optional: neighborhood, what kind of place it is, an end date, which utilities are included, and amenities.',
    limitations: ['I can’t fill in or submit the form for you.'],
    links: [{ label: 'List a place', to: ROUTES.newListing }],
  },
  {
    id: 'lister-tour-360', name: 'Tour studio and 360° tours', topic: 'lister', status: 'available',
    intents: [/\btour studio\b|\b(?:make|create|build|record|shoot|add|generate)\b.{0,25}\b(?:360|panoram\w*)|\bpanoram\w*\b|\b(?:make|create|build|record|shoot)\b.{0,25}\btours?\b.{0,25}\b(?:phone|videos?)\b/],
    examples: ['What is Tour studio?', 'How do I make a 360 tour?', 'Can I create a 360° tour from phone videos?', 'How do I add a 360 tour to my listing?'],
    followUps: [/^(?:and )?(?:where|how) (?:do i|can i) (?:find|open|start|get to) (?:it|that|the studio)\b/, /\b(?:does|will) (?:it|that|the tour) (?:upload|save|show|appear|work)\b/, /^(?:and )?(?:who|can) (?:else )?(?:can )?(?:see|view) (?:it|that|the tour)\b/],
    followUpExamples: ['Where do I find it?', 'Will it show on my listing?', 'Who can see it?'],
    instructions: 'Tour studio (in the sidebar) makes a 360° tour from short phone videos, one per room. Pick a listing, add a room, and record about 20–30 seconds standing in the middle of the room, turning slowly in one full circle with the phone level. The video is turned into a panorama in your browser and nothing is uploaded. You can name each room, optionally enter its width and length, and place an arrow that links to the next room, then preview it and choose Save tour.',
    limitations: ['A saved tour is stored in the browser you made it in, so it shows on that listing’s page on that browser only. Other people can’t see it until the tour file (Download tour file) is added to the site by the RentCheck team.', 'It’s separate from the measured 3D tour, which is made from one uploaded walkthrough video.', 'I can’t make or attach a tour from the chat.'],
    links: [{ label: 'Tour studio', to: ROUTES.tourStudio }],
  },
  {
    id: 'lister-tour', name: 'Adding a tour to a listing', topic: 'lister', status: 'available',
    intents: [/\b(?:add|upload|create|make|generate|build|produce|put|attach|include|record|set up)\b.{0,25}\b(?:3d|virtual|walk-?through|tour|reconstruction)\b|\breconstruct(?:ion|ing)?\b.{0,25}\b(?:3d|room|place|apartment|listing)\b|\bwalk-?through video\b|\b(?:3d|virtual) tour\b.{0,25}\b(?:my|to my) (?:listing|place|apartment)/],
    examples: ['How do I add a 3D tour?', 'Can I upload a walkthrough video?', 'How do I add a tour to my listing?', 'How do I generate a 3D reconstruction?'],
    followUps: [/^(?:and )?(?:which|what) (?:one|kind|type)\b/, /\bwhich (?:tour|one) (?:should|do) i\b/],
    followUpExamples: ['Which one should I use?'],
    instructions: ctx => `There are two kinds. A 360° tour is made in Tour studio (in the sidebar) from short phone videos, one per room, and is processed in your browser. A measured 3D tour is made from one walkthrough video: save your listing, then open Edit on it and use the 3D tour section to upload an MP4 or MOV of 15–45 seconds (up to 40 MiB), watch its status, preview it and choose Publish 3D tour.${ctx.tourUploads ? '' : ' Walkthrough uploads aren’t switched on here, so the 3D tour section shows “Walkthrough processing is currently unavailable”. Tour studio works.'}`,
    limitations: ['A 360° tour made in Tour studio is saved in your browser only; it isn’t attached to the listing for other people.', 'I can’t upload videos or publish tours from the chat.'],
    links: [{ label: 'Tour studio', to: ROUTES.tourStudio }, { label: 'My listings', to: ROUTES.myListings }],
  },
  {
    id: 'lister-photos', name: 'Uploading listing photos', topic: 'lister', status: 'available', requiresSignIn: true,
    intents: [/\b(?:upload|add|change|replace|attach|remove|delete|how many|take|choose|pick|set|reorder|rearrange|drag)\b.{0,25}\b(?:photos?|photographs?|pictures?|pics|images?)\b|\b(?:photos?|photographs?|pictures?|images?)\b.{0,20}\b(?:size|format|limit|upload|maximum|max)|\b(?:photos?|photographs?|pictures?)\b.{0,25}\b(?:required|mandatory|needed|necessary|optional)\b|\b(?:need|require)\w*\b.{0,15}\b(?:photos?|photographs?|pictures?)\b|\bcover (?:photo|picture|image)\b|\b(?:camera|capture)\b.{0,25}\b(?:photos?|listing|upload)|\b(?:photos?|listing)\b.{0,25}\bcamera\b/],
    examples: ['How do I upload photographs?', 'How many photos can I add?', 'How do I choose the cover photo?', 'Can I take a photo with my phone camera when listing?', 'Can I drag photos to reorder them?'],
    followUps: [/^(?:and |what about |how about )?(?:the )?(?:photos?|photographs?|pictures?)\??$/, /^(?:and )?(?:what about )?(?:the )?(?:cover|camera|limit|maximum|order)\b/, /\bcamera\b/, /\bhow many\b/, /\b(?:make|set|choose|change)\b.{0,15}\bcover\b/],
    followUpExamples: ['What about photos?', 'How many can I add?', 'And the cover?', 'Can I use my camera?'],
    instructions: 'In the form’s Photos section you can add up to 5 photos: Take a photo opens your camera on a phone, Choose photos lets you select several at once, and you can drop files onto it. Big phone photos are resized automatically. The first photo is the cover; pick another and choose Make cover, use the arrows to reorder, or the X to remove one. At least one photo is required to publish.',
    limitations: ctx => ['If you try to add a sixth, the form says you can add up to 5 and asks you to remove one first.', ...(ctx.demo ? ['In this demo, photos are stored in this browser and are limited to about 3 MB in total.'] : [])],
    links: [{ label: 'List a place', to: ROUTES.newListing }],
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
    id: 'lister-list', name: 'Listing a place', topic: 'lister', status: 'available', requiresSignIn: true,
    intents: [new RegExp(String.raw`\b${VERB}\b.{0,30}\b(?:my|a|an|our)\b.{0,20}\b${PLACE}\b|\bi(?:'m| am) a (?:landlord|lister|property (?:owner|manager)|host)\b|\b(?:become|be) a (?:lister|host|landlord)\b|\bfind (?:a )?(?:tenants?|renters?|subtenants?)\b`)],
    examples: ['How do I list my apartment?', 'I’m a landlord, how does this work for me?', 'Can I post my room here?', 'How do I create a listing?'],
    followUps: [/^(?:and )?(?:where|how) (?:do i|can i) (?:start|begin|find (?:it|the form))\b/, /^(?:and )?(?:what|then what) (?:happens )?next\b/, /^(?:and )?(?:is it|does it) (?:free|cost)\b/],
    followUpExamples: ['Where do I start?', 'What happens next?'],
    instructions: 'Choose List a place (the + at the top, or on My listings) and fill in the form: basics, location, property details, utilities, amenities, photos and your display name. Then choose Publish your place. Afterwards, manage it in My listings: edit it, mark it rented, delete it, and read renters’ messages there.',
    limitations: ['I can’t create listings from the chat. Ask me what the form needs, or about photos, subleases and tours.'],
    links: [{ label: 'List a place', to: ROUTES.newListing }, { label: 'My listings', to: ROUTES.myListings }],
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
    intents: [/\b(?:price[- ]?drop|price alerts?|rent alerts?|my alerts?|alerts?|notifications?)\b.{0,40}\b(?:how|work|manage|turn off|stop|cancel|delete|remove|see|view|where|list|unsubscribe|change)\b|\b(?:how|where|what)\b.{0,30}\b(?:price[- ]?drop|price alerts?|alerts?|notifications?)\b|\bunsubscribe\b|\b(?:stop|cancel|end|quit|turn off|delete|remove|disable)\b.{0,25}\b(?:tracking|watching|alerts?|notifications?)\b|\b(?:don'?t|do not|never|stop)\b.{0,12}\b(?:email(?:ing)?|notify(?:ing)?|alert(?:ing)?|text(?:ing)?|ping(?:ing)?)\s+me\b/],
    examples: ['How do price-drop alerts work?', 'How do I turn off my alerts?', 'how do I stop price drop notifications', 'Stop tracking this property.', 'Stop watching this listing', 'Cancel my alert for this listing', 'Don’t email me about this place'],
    instructions: 'Ask me something like “email me if 42 Maple Street drops below $1,800” to set one up. You confirm your email, then save it yourself; nothing is set until you do. Your alerts are under Saved → Price-drop alerts, where you can turn each one off.',
    limitations: ctx => ['Alerts work for places posted on RentCheck; listings from other sites can’t be watched.', 'I can’t turn an alert off from the chat. To change the price, ask me for a new alert and save it; that replaces the old one.', ...(ctx.alertEmails ? [] : ['Email delivery isn’t switched on yet, so saved alerts don’t send anything for now.'])],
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
    instructions: 'There are two kinds of listings. Places posted on RentCheck by their owners open on RentCheck, can be saved, contacted through RentCheck and watched with price-drop alerts. Listings collected from landlord sites, Rutgers directories and listing sites link to their source, show the date their price was checked and a source tier, and show the landlord or leasing office’s public contact details to logged-in users, with a link to the original listing.',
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
    id: 'platform-tours', name: 'Viewing tours', topic: 'platform', status: 'available',
    intents: [/\b(?:3d|virtual|360) tours?\b|\btours?\b.{0,20}\b(?:work|mean|what|how|see|view|find|where|show|available)\b|\bwhat (?:is|are) (?:a |the )?tours?\b|\bwalk-?through\b|\b(?:see|view|watch|find|open|look at)\b.{0,25}\btours?\b|\b(?:which|what|any) (?:listings|places|properties|apartments)\b.{0,25}\btours?\b/],
    examples: ['What are 3D tours?', 'how do the tours work', 'How do I see the tour for a property?', 'Which listings have a tour?', 'Where can I find a 360 tour?'],
    followUps: [/^(?:and )?(?:where|how) (?:do i|can i) (?:find|see|open|view)\b.{0,15}\b(?:it|them|one)\b/, /\bwhy (?:isn't|is there no|don't i see)\b.{0,25}\btour\b/],
    followUpExamples: ['Where do I find it?', 'Why isn’t there a tour on this one?'],
    instructions: 'Open a listing posted on RentCheck. Its page shows a 360° tour section near the top when one exists (otherwise a note that there’s no 360° tour yet, with a link to Tour studio), and, where the 3D tour service is connected, a 3D tour you can open and ask about. On a 3D tour, Ask about this place answers room-size and furniture questions from the tour’s measurements, when it has them. The Sample 3D tour in the sidebar shows how it works.',
    limitations: ctx => ['Listings collected from other sites don’t have tours here.', ctx.demo ? 'Ask about this place isn’t connected in this demo.' : 'Ask about this place needs you to be logged in.', 'Many listings have no tour yet.'],
    links: [{ label: 'Sample 3D tour', to: ROUTES.sampleTour }, { label: 'Tour studio', to: ROUTES.tourStudio }],
  },
  {
    id: 'privacy-owner-details', name: 'Owners’ contact details', topic: 'platform', status: 'available',
    intents: [/\b(?:phone|number|email|e-mail|contact (?:info|information|details)|home address|full name|who is)\b.{0,25}\b(?:owner|landlord|lister|host|poster|leasing office|property manager)s?\b|\b(?:owner|landlord|lister|host|poster|leasing office)(?:'s|s)?\b.{0,20}\b(?:phone|number|email|e-mail|contact (?:info|information|details))\b/],
    examples: ['What’s the landlord’s phone number for 42 Maple Street?', 'give me the owner’s email', 'What are the leasing office contact details?'],
    instructions: 'I don’t read out anyone’s phone number or email. On a place posted on RentCheck, the owner’s email and phone aren’t shown; use Contact the owner and they reply to you by email. On a listing collected from another site, the listing page has a Contact the landlord panel with the landlord or leasing office’s public business contact (phone, email, website, hours) once you’re logged in, plus a link to the original listing.',
    limitations: ['If you’re logged out, the panel asks you to log in to see the details.', 'Some listings have no stored contact, in which case use the contact form or phone number on the original listing.'],
  },
  {
    id: 'platform-contact', name: 'Contacting a landlord or owner', topic: 'platform', status: 'available', requiresSignIn: true,
    intents: [/\b(?:contact|message|email|reach|call|text|talk to|get in touch with|inquire|enquire)\b.{0,25}\b(?:the |an? )?(?:owner|landlord|lister|host|agent|property manager|poster|leasing office|leasing agent|management)s?\b/, /\b(?:landlord|owner|leasing office)s?\b.{0,20}\b(?:contact|reach|message|inquir)/],
    examples: ['How do I contact a landlord?', 'can I message the owner', 'How can I reach the leasing office?', 'How do I get in touch with the landlord?'],
    followUps: [/\b(?:only|just)\b.{0,15}\b(?:logged|signed)[- ]in\b/, /\bwhy (?:can't|cannot|can i not) (?:i )?see\b.{0,25}\b(?:contact|phone|email|details)\b/, /^(?:and )?(?:can i|how do i) (?:call|phone|email|text) (?:them|him|her)\b/],
    followUpExamples: ['Is that only for logged-in users?', 'Why can’t I see the contact details?', 'Can I call them?'],
    instructions: 'It depends on the listing. On a place posted on RentCheck, use Contact the owner on its page; the owner sees your message in My listings and replies by email. On a listing collected from another site, the page has a Contact the landlord panel with the landlord or leasing office’s public business contact: Email about this place (with a ready message), Call, the leasing website, and a link to the original listing. Those details appear only after you log in; logged out you’ll see a Log in to see contact details button.',
    limitations: ['RentCheck doesn’t share the email address or phone number of people who posted on RentCheck.', 'I can’t send messages for you.'],
  },
  {
    id: 'platform-navigation', name: 'Finding your way around', topic: 'platform', status: 'available',
    intents: [/\b(?:where|how)\b.{0,25}\b(?:is|are|do i (?:find|get to|open)|can i (?:find|get to))\b.{0,20}\b(?:the )?(?:sidebar|menu|navigation|pages?|sections?)\b|\bwhat(?:'s|s| is| are)? (?:is |are )?in the (?:sidebar|menu)\b|\b(?:navigate|get around|find my way)\b|\bwhere (?:do i|can i) (?:post|manage|see my listings|find my (?:listings|saved))\b/],
    examples: ['What’s in the sidebar?', 'whats in the menu', 'How do I navigate RentCheck?', 'Where do I manage my listings?'],
    followUps: [/^(?:and )?what else is (?:in|on) (?:it|the (?:sidebar|menu))\??$/],
    followUpExamples: ['What else is in the sidebar?'],
    instructions: 'The sidebar has Map search and Properties (to find places), Check a price, Saved (favourites and price alerts), My listings (to manage places you’ve posted and read renters’ messages), 3D tour (the sample), Tour studio (make a 360° tour) and Trust tiers. To post a place, use the + at the top. Renters mostly use Map search, Properties, Check a price and Saved; listers use the + and My listings.',
    links: [{ label: 'Map search', to: ROUTES.browse }, { label: 'My listings', to: ROUTES.myListings }, { label: 'Tour studio', to: ROUTES.tourStudio }],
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
