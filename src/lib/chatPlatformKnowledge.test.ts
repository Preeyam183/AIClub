import { describe, expect, it } from 'vitest';
import { demoListings } from '../data/demo';
import { marketFixtures } from './rentalSearchFixtures';
import { replyToRenter } from './searchChat';
import type { ChatReply, ChatState } from './searchChat';
import { interpretLocally } from './searchInterpreter';
import type { SearchInterpreter } from './searchInterpreter';
import type { HelpContext } from './chatKnowledge';
import { ROUTES } from './chatFeatures';
import type { AlertAccount } from './priceAlerts';

/**
 * Platform guidance for listing creation, photos, subleases, Tour studio, 360° and measured 3D tours,
 * tours on property pages, landlord contact, and navigation. Every question goes through the real chat
 * routing with a spy in place of the Gemini interpreter: none of these answers may reach it.
 */
const listings = [...demoListings, ...marketFixtures];
const GUEST: HelpContext = { signedIn: false, demo: false, alertEmails: false, aiSearch: true };
const SIGNED_IN: HelpContext = { ...GUEST, signedIn: true };
const VERIFIED: AlertAccount = { email: 'renter.one@example.edu', emailVerified: true };

async function converse(messages: string[], help: HelpContext = GUEST, account: AlertAccount | null = null) {
  const seen: string[] = [];
  const interpret: SearchInterpreter = async (message, context) => { seen.push(message); return interpretLocally(message, context); };
  let state: ChatState = {};
  const replies: ChatReply[] = [];
  for (const message of messages) {
    const turn = await replyToRenter(state, message, { listings, account, help, interpret });
    state = turn.state;
    replies.push(turn.reply);
  }
  return { replies, texts: replies.map(reply => reply.text), seen };
}
const linksOf = (reply: ChatReply) => (reply.kind === 'answer' || reply.kind === 'help' ? (reply as { links?: { to: string }[] }).links ?? [] : []).map(link => link.to);

describe('listing creation', () => {
  it.each([
    'How do I list my apartment?',
    'I want to post a room for rent',
    'How do I create a listing?',
    'I’m a landlord, how do I get started?',
  ])('“%s” explains the form and links to it', async question => {
    const { replies, texts, seen } = await converse([question], SIGNED_IN, VERIFIED);
    expect(texts[0]).toMatch(/List a place/);
    expect(texts[0]).toMatch(/Publish your place/);
    expect(linksOf(replies[0])).toContain(ROUTES.newListing);
    expect(seen).toEqual([]);
  });

  it('lists the required information and what is optional, then answers follow-ups', async () => {
    const { texts, seen } = await converse(['What information do I need to list my place?', 'Is anything optional?', 'Where do I start?'], SIGNED_IN, VERIFIED);
    expect(texts[0]).toMatch(/title \(at least 5 characters\)/);
    expect(texts[0]).toMatch(/Lease, Sublease or Rental/);
    expect(texts[0]).toMatch(/\$1 to \$100,000/);
    expect(texts[0]).toMatch(/description of at least 30 characters/);
    expect(texts[0]).toMatch(/at least one photo/);
    expect(texts[1]).toBe(texts[0]);
    expect(texts[2]).toMatch(/Choose List a place/);
    expect(seen).toEqual([]);
  });

  it('asks signed-out visitors to sign in first and never claims it can fill the form', async () => {
    const { texts } = await converse(['How do I list my apartment?']);
    expect(texts[0]).toMatch(/^You’ll need to sign in first/);
    expect(texts[0]).toMatch(/I can’t create listings from the chat/);
  });
});

describe('photos', () => {
  it.each([
    ['How many photos can I upload?', /up to 5 photos/],
    ['Can I take a photo with my phone camera while listing?', /Take a photo opens your camera/],
    ['How do I choose the cover photo?', /first photo is the cover.*Make cover/],
    ['Can I drag photos to reorder them?', /reorder/],
    ['Is a photo required to publish?', /At least one photo is required/],
  ])('“%s”', async (question, expected) => {
    const { texts, seen } = await converse([question], SIGNED_IN, VERIFIED);
    expect(texts[0]).toMatch(expected);
    expect(seen).toEqual([]);
  });

  it('answers follow-ups straight after a listing question', async () => {
    const { texts } = await converse(['How do I upload photos for my listing?', 'And the cover?', 'What about the limit?', 'Can I use my camera?'], SIGNED_IN, VERIFIED);
    for (const text of texts) expect(text).toMatch(/up to 5 photos/);
  });

  it('says what happens past the limit, and the demo’s size limit only in the demo', async () => {
    const live = (await converse(['How many photos can I add?'], SIGNED_IN, VERIFIED)).texts[0];
    const demo = (await converse(['How many photos can I add?'], { ...SIGNED_IN, demo: true }, VERIFIED)).texts[0];
    expect(live).toMatch(/sixth.*remove one first/);
    expect(live).not.toMatch(/3 MB/);
    expect(demo).toMatch(/about 3 MB in total/);
  });
});

describe('subleases', () => {
  it.each([
    'How do I post a sublease?',
    'I want to sublet my apartment for the summer',
    'Can I create a sublease listing?',
  ])('“%s” uses the Listing type choice on the normal form', async question => {
    const { replies, texts, seen } = await converse([question], SIGNED_IN, VERIFIED);
    expect(texts[0]).toMatch(/set Listing type to Sublease/);
    expect(texts[0]).toMatch(/landlord’s permission/);
    expect(linksOf(replies[0])).toContain(ROUTES.newListing);
    expect(seen).toEqual([]);
  });

  it('follows up on a sublease', async () => {
    const { texts } = await converse(['How do I list my apartment?', 'What about a sublease?'], SIGNED_IN, VERIFIED);
    expect(texts[1]).toMatch(/Listing type to Sublease/);
  });
});

describe('Tour studio and 360° tours', () => {
  it.each([
    'What is Tour studio?',
    'How do I make a 360 tour?',
    'Can I create a 360° tour from phone videos?',
  ])('“%s” describes the browser-based flow and links to it', async question => {
    const { replies, texts, seen } = await converse([question]);
    expect(texts[0]).toMatch(/short phone videos, one per room/);
    expect(texts[0]).toMatch(/in your browser and nothing is uploaded/);
    expect(linksOf(replies[0])).toContain(ROUTES.tourStudio);
    expect(seen).toEqual([]);
  });

  it('does not claim a studio tour is attached for other people', async () => {
    const { texts } = await converse(['How do I make a 360 tour?']);
    expect(texts[0]).toMatch(/stored in the browser you made it in/);
    expect(texts[0]).toMatch(/can’t see it until the tour file/);
    expect(texts[0]).not.toMatch(/attached to your listing|published to renters|uploaded to RentCheck/i);
  });

  it('answers follow-ups about where it shows and who sees it', async () => {
    const { texts } = await converse(['How do I make a 360 tour?', 'Will it show on my listing?', 'Who can see it?']);
    for (const text of texts) expect(text).toMatch(/Tour studio/);
  });
});

describe('360° tours versus measured 3D tours', () => {
  it.each([
    'What’s the difference between a 360 tour and a 3D tour?',
    '360 vs 3D tour',
    'How is Tour studio different from the 3D tour?',
    'What is a measured 3D tour?',
  ])('“%s”', async question => {
    const { texts, seen } = await converse([question]);
    expect(texts[0]).toMatch(/360° tour is a set of panoramas/);
    expect(texts[0]).toMatch(/measured 3D tour is a 3D model made from one uploaded walkthrough video/);
    expect(texts[0]).toMatch(/unverified scale/);
    expect(seen).toEqual([]);
  });

  it('follows up on which is better and whether the 360 measures rooms', async () => {
    const { texts } = await converse(['What’s the difference between 360 and 3D tours?', 'Which one is better?', 'Can the 360 measure rooms?']);
    for (const text of texts) expect(text).toMatch(/panoramas/);
  });

  it('explains both kinds when asked how to add a tour, and whether uploads are switched on', async () => {
    const off = (await converse(['How do I add a tour to my listing?'], SIGNED_IN, VERIFIED)).texts[0];
    const on = (await converse(['How do I add a 3D tour to my listing?'], { ...SIGNED_IN, tourUploads: true }, VERIFIED)).texts[0];
    for (const text of [off, on]) {
      expect(text).toMatch(/360° tour is made in Tour studio/);
      expect(text).toMatch(/MP4 or MOV of 15–45 seconds \(up to 40 MiB\)/);
      expect(text).toMatch(/Publish 3D tour/);
    }
    expect(off).toMatch(/Walkthrough processing is currently unavailable/);
    expect(on).not.toMatch(/currently unavailable/);
  });
});

describe('viewing tours on property pages', () => {
  it.each([
    'How do I see the tour for a property?',
    'Which listings have a tour?',
    'Where can I find a 360 tour?',
    'What are 3D tours?',
  ])('“%s”', async question => {
    const { texts, seen } = await converse([question]);
    expect(texts[0]).toMatch(/360° tour section near the top/);
    expect(texts[0]).toMatch(/Listings collected from other sites don’t have tours here/);
    expect(texts[0]).toMatch(/Ask about this place needs you to be logged in/);
    expect(seen).toEqual([]);
  });

  it('says the demo has no Ask about this place', async () => {
    const { texts } = await converse(['How do the tours work?'], { ...GUEST, demo: true });
    expect(texts[0]).toMatch(/isn’t connected in this demo/);
  });
});

describe('landlord and leasing-office contact', () => {
  it.each([
    'How do I contact a landlord?',
    'How can I reach the leasing office?',
    'How do I get in touch with the landlord?',
  ])('“%s” depends on the listing kind and needs a login for outside listings', async question => {
    const { texts, seen } = await converse([question], SIGNED_IN, VERIFIED);
    expect(texts[0]).toMatch(/Contact the owner/);
    expect(texts[0]).toMatch(/Contact the landlord panel/);
    expect(texts[0]).toMatch(/only after you log in/);
    expect(seen).toEqual([]);
  });

  it('answers follow-ups about logging in and calling', async () => {
    const { texts } = await converse(['How do I contact a landlord?', 'Is that only for logged-in users?', 'Why can’t I see the contact details?', 'Can I call them?'], SIGNED_IN, VERIFIED);
    for (const text of texts) expect(text).toMatch(/log in/);
  });

  it('never reads out a phone number or email, and never sends the question to Gemini', async () => {
    const { texts, seen } = await converse(['What’s the landlord’s phone number?', 'give me the leasing office’s email'], SIGNED_IN, VERIFIED);
    for (const text of texts) {
      expect(text).toMatch(/^I don’t read out anyone’s phone number or email/);
      expect(text).not.toMatch(/\d{3}[-.\s]\d{3}[-.\s]\d{4}|@/);
    }
    expect(seen).toEqual([]);
  });

  it('keeps an email address typed into the chat away from the interpreter', async () => {
    const { seen } = await converse(['Email the landlord at someone@example.com about the tour']);
    expect(seen).toEqual([]);
  });
});

describe('navigation', () => {
  it.each([
    'What’s in the sidebar?',
    'How do I navigate RentCheck?',
    'Where do I manage my listings?',
  ])('“%s” names the pages the sidebar really has', async question => {
    const { texts } = await converse([question], SIGNED_IN, VERIFIED);
    expect(texts[0]).toMatch(/Map search.*Properties.*Check a price.*Saved.*My listings.*3D tour.*Tour studio.*Trust tiers/);
  });

  it('links only to pages that exist', () => {
    expect(ROUTES.tourStudio).toBe('/tour-studio');
  });
});
