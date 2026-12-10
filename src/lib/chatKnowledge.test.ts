import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { FEATURES, ROUTES } from './chatFeatures';
import { answerFeature, fairHousingConcern, findFeature, findHelp, mentionsEmail } from './chatKnowledge';
import type { FeatureEntry, HelpContext } from './chatKnowledge';

const GUEST: HelpContext = { signedIn: false, demo: false, alertEmails: false, aiSearch: false };
const SIGNED_IN: HelpContext = { ...GUEST, signedIn: true, email: 'renter.one@example.edu' };
const DEMO: HelpContext = { ...GUEST, demo: true };
const CONTEXTS = { GUEST, SIGNED_IN, DEMO, LIVE: { ...SIGNED_IN, alertEmails: true, aiSearch: true } };

/** The app's routes, read from the router, so a renamed page fails here instead of in the chat. */
const ROUTER = readFileSync(new URL('../main.tsx', import.meta.url), 'utf8');
const appPaths = [...ROUTER.matchAll(/path="([^"]+)"/g)].map(match => match[1]).filter(path => path !== '*');
const routeExists = (to: string) => {
  const path = to.split(/[?#]/)[0].replace(/^\//, '');
  return path === '' || appPaths.some(pattern => new RegExp(`^${pattern.replace(/:[^/]+/g, '[^/]+')}$`).test(path));
};

describe('feature entries', () => {
  it('have unique ids, a name and at least one example', () => {
    expect(new Set(FEATURES.map(entry => entry.id)).size).toBe(FEATURES.length);
    for (const entry of FEATURES) {
      expect(entry.name, entry.id).toBeTruthy();
      expect(entry.examples.length, entry.id).toBeGreaterThan(0);
    }
  });

  it.each(FEATURES.flatMap(entry => entry.examples.map(example => [entry.id, example])))('%s answers “%s”', (id, example) => {
    expect(findFeature(example)?.id).toBe(id);
  });

  it.each(FEATURES.flatMap(entry => (entry.followUpExamples ?? []).map(example => [entry.id, example, entry.topic] as const)))('%s answers the follow-up “%s” right after its topic', (id, example, topic) => {
    expect(findFeature(example, FEATURES, topic)?.id).toBe(id);
  });

  it('only link to pages that exist', () => {
    expect(Object.values(ROUTES).every(routeExists)).toBe(true);
    for (const entry of FEATURES) {
      for (const ctx of Object.values(CONTEXTS)) {
        for (const link of answerFeature(entry, ctx).links) expect(routeExists(link.to), `${entry.id} → ${link.to}`).toBe(true);
      }
    }
  });

  it('give verified steps for every available or unsupported feature, in every situation', () => {
    for (const entry of FEATURES) {
      for (const ctx of Object.values(CONTEXTS)) {
        const answer = answerFeature(entry, ctx);
        expect(answer.text.length, `${entry.id}`).toBeGreaterThan(20);
        if (answer.status === 'available' || answer.status === 'unsupported') expect(entry.instructions, entry.id).toBeDefined();
      }
    }
  });
});

describe('features still being built by the team', () => {
  const unfinished = FEATURES.filter(entry => entry.status === 'in-development');

  it('include listing a place, the listing form, photos, 3D tours and subleases', () => {
    expect(unfinished.map(entry => entry.id).sort()).toEqual(['lister-info', 'lister-list', 'lister-photos', 'lister-sublease', 'lister-tour']);
  });

  it.each([
    ['How do I list my apartment?', 'Listing a place'],
    ['How do I upload photographs?', 'Uploading listing photos'],
    ['How do I add a 3D tour?', 'Adding a 3D tour to a listing'],
    ['How do I post a sublease?', 'Posting a sublease'],
    ['What information do I need to provide to list my place?', 'The listing form'],
  ])('recognise “%s” without inventing steps or linking to the unfinished page', (question, name) => {
    const answer = findHelp(question, GUEST)!;
    expect(answer.status).toBe('in-development');
    expect(answer.text).toContain(`${name} is still being finished by the RentCheck team, so I can’t give you steps for it yet.`);
    expect(answer.text).not.toMatch(/\b(?:Publish|JPG|PNG|MB|MP4|MOV|Walkthrough|Choose List a place)\b/);
    expect(answer.links.map(link => link.to)).not.toContain(ROUTES.newListing);
  });

  it('carry no instructions until a teammate writes them', () => {
    for (const entry of unfinished) expect(entry.instructions, entry.id).toBeUndefined();
  });

  it('become available by editing the entry alone, with no change to the chat', () => {
    const photos = FEATURES.find(entry => entry.id === 'lister-photos')!;
    const finished: FeatureEntry = { ...photos, status: 'available', instructions: 'Add photos in the Photos step.', links: [{ label: 'List a place', to: ROUTES.newListing }] };
    const features = FEATURES.map(entry => entry.id === photos.id ? finished : entry);
    expect(findHelp('How do I upload photographs?', SIGNED_IN, undefined, features)).toEqual({
      id: 'lister-photos', topic: 'lister', status: 'available', text: 'Add photos in the Photos step.', links: [{ label: 'List a place', to: '/listings/new' }],
    });
    expect(findHelp('How do I upload photographs?', GUEST, undefined, features)!.text).toBe('You’ll need to sign in first (Log in or Sign up, top right). Add photos in the Photos step.');
  });
});

describe('answers follow what is switched on', () => {
  it('asks guests to sign in first only where the feature needs it', () => {
    expect(findHelp('How do I edit my listing?', GUEST)!.text).toMatch(/^You’ll need to sign in first/);
    expect(findHelp('How do I edit my listing?', SIGNED_IN)!.text).toMatch(/^Open My listings/);
    expect(findHelp('What locations does it cover?', GUEST)!.text).not.toMatch(/sign in/);
  });

  it('says alert emails aren’t being sent until the worker is switched on', () => {
    expect(findHelp('How do price-drop alerts work?', GUEST)!.text).toContain('Email delivery isn’t switched on yet');
    expect(findHelp('How do price-drop alerts work?', CONTEXTS.LIVE)!.text).not.toContain('switched on');
  });

  it('says Google sign-in isn’t part of the demo', () => {
    expect(findHelp('Can I log in with Google?', DEMO)).toMatchObject({ status: 'not-configured', text: 'Google sign-in isn’t switched on here yet. This demo uses a local demo account instead.' });
    expect(findHelp('Can I log in with Google?', GUEST)!.text).toBe('Choose Log in, then Sign in with Google (or Sign up, then Sign up with Google). If Google sign-in doesn’t work for your account, use an emailed link instead.');
  });

  it('describes what goes to Gemini only when AI search is on, and never emails', () => {
    expect(findHelp('What do you do with my data?', GUEST)!.text).toContain('Search messages aren’t sent to an AI service right now.');
    const live = findHelp('What do you do with my data?', CONTEXTS.LIVE)!.text;
    expect(live).toContain('may be sent to Google Gemini');
    expect(live).toContain('email addresses are never sent');
  });

  it('shows the signed-in email only to that person', () => {
    expect(findHelp('Am I signed in?', SIGNED_IN)!.text).toBe('You’re signed in as renter.one@example.edu.');
    expect(findHelp('Am I signed in?', GUEST)!.text).toBe('You’re not signed in. Choose Log in or Sign up at the top right.');
  });
});

describe('fair housing', () => {
  it.each([
    ['Find me a place with no kids around', 'renter'],
    ['quiet place, no families', 'renter'],
    ['apartments in a mostly white neighborhood', 'renter'],
    ['somewhere without muslims', 'renter'],
    ['no section 8', 'renter'],
    ['I dont want to rent my apartment to families with children', 'lister'],
    ['I only rent to international students', 'lister'],
    ['no black tenants for my listing', 'lister'],
  ])('flags “%s” (%s)', (message, who) => {
    expect(fairHousingConcern(message)).toBe(who);
  });

  it.each(['no black mold please, 2 bedrooms near college ave', 'wheelchair accessible studio near College Ave', '2 bedroom for my family near college ave', 'studio near the Asian market', 'Is there a white board in the room?', 'pet friendly place, no carpet'])('leaves “%s” alone', message => {
    expect(fairHousingConcern(message)).toBeNull();
  });
});

it('spots email addresses so they can be kept from the AI interpreter', () => {
  expect(mentionsEmail('my email is Jo.Renter+rc@example.edu')).toBe(true);
  expect(mentionsEmail('studio @ college ave under $1,500')).toBe(false);
});

describe('the redesigned navigation', () => {
  const GUEST_CTX = { signedIn: false, email: null, demo: false, alertEmails: false, aiSearch: false };
  const SIGNED_IN = { ...GUEST_CTX, signedIn: true, email: 'renter.one@example.edu' };
  it('signs out from the account menu', () => {
    expect(findHelp('How do I log out?', SIGNED_IN)!.text).toBe('Open the account menu (your email, at the top right) and choose Sign out. Signing out also clears this chat.');
  });
  it('explains the Notifications bell apart from price-drop alerts', () => {
    expect(findHelp('where are my notifications', SIGNED_IN)).toMatchObject({ id: 'platform-notifications' });
    expect(findHelp('how do I stop price drop notifications', SIGNED_IN)).toMatchObject({ id: 'platform-alerts' });
  });
  it('names Map search, Properties and Trust tiers as the sidebar does', () => {
    expect(findHelp('where is the map view?', GUEST_CTX)!.links).toEqual([{ label: 'Map search', to: '/' }, { label: 'Properties', to: '/?view=list' }]);
    expect(findHelp('how do I avoid scams?', GUEST_CTX)!.links).toEqual([{ label: 'Trust tiers', to: '/sources' }]);
  });
  it('still says listing creation, photos and tours are being finished', () => {
    for (const question of ['How do I list my apartment?', 'How do I upload photos?', 'How do I add a 3D tour to my listing?']) {
      expect(findHelp(question, SIGNED_IN), question).toMatchObject({ status: 'in-development' });
    }
  });
});
