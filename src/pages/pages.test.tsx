import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AppProvider } from '../context/AppContext';
import { Layout, pageListingId } from '../components/Layout';
import { AuthModal } from '../components/AuthModal';
import { ImportedCard } from '../components/ImportedCard';
import { BrowsePage } from './BrowsePage';
import { PriceCheckPage } from './PriceCheckPage';
import { ImportedListingPage } from './ImportedListingPage';
import { ListingPage } from './ListingPage';
import { ListingFormPage } from './ListingFormPage';
import { MyListingsPage } from './MyListingsPage';
import { SavedAlertsList, SavedPage } from './SavedPage';
import { DEMO_USER_ID, demoListings } from '../data/demo';
import { AlertPreviewCard, EXAMPLES, GREETING, RentalSearchChat } from '../components/RentalSearchChat';
import { marketFixtures } from '../lib/rentalSearchFixtures';
import { ChatSession } from '../lib/chatSession';
import { listingPrice } from '../lib/rentalSearch';
import { demoCatalog, importedListingPath, importedTitle, isBrowsableImport, sourceLink } from '../lib/catalog';

// Keep page tests deterministic and offline even after a developer adds real
// project credentials to .env.local.
vi.mock('../lib/supabase', () => ({ isDemo: true, supabase: null }));

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value), removeItem: (key: string) => data.delete(key) });
});
afterEach(() => vi.unstubAllGlobals());

function render(path: string) {
  return renderToString(<MemoryRouter initialEntries={[path]}><AppProvider><Routes><Route element={<Layout />}><Route index element={<BrowsePage />} /><Route path="check" element={<PriceCheckPage />} /><Route path="listings/new" element={<ListingFormPage />} /><Route path="listings/imported/:source/:sourceId" element={<ImportedListingPage />} /><Route path="listings/:id" element={<ListingPage />} /><Route path="listings/:id/edit" element={<ListingFormPage />} /><Route path="my-listings" element={<MyListingsPage />} /><Route path="saved" element={<SavedPage />} />{/* Placeholders: only the path matters to the layout. */}<Route path="sources" element={<p />} /><Route path="sample-tour" element={<p />} /><Route path="admin" element={<p />} /></Route></Routes></AppProvider></MemoryRouter>);
}
function signIn() { localStorage.setItem('rentcheck-user-v1', JSON.stringify({ id: DEMO_USER_ID, email: 'you@example.com' })); }

describe('page rendering', () => {
  it('renders the unified catalog with both listing sources', () => {
    const html = render('/');
    for (const item of demoListings) expect(html).toContain(item.title);
    expect(html).toContain('Demo data');
    expect(html).toContain('Search location');
    expect(html).toContain('View source');
    expect(html).toContain('Check a price');
    expect(render('/?source=imported')).not.toContain(demoListings[0].title);
    expect(render('/?source=landlord')).not.toContain('View source');
  });
  it('prefills known listing values in the price checker', () => {
    const html = render('/check?price=1800&basis=per_unit&beds=2&area=College%20Ave');
    expect(html).toContain('Check a price.');
    expect(html).toContain('value="1800"');
    expect(html).toContain('value="per_unit" selected=""');
    expect(html).toContain('value="2" selected=""');
  });
  it('starts the Ask RentCheck bubble closed and silent on Browse', () => {
    const html = render('/');
    expect(html).toMatch(/<button[^>]*class="ask-rentcheck-launcher"[^>]*aria-expanded="false"[^>]*>.*Ask RentCheck<\/span><\/button>/);
    expect(html).not.toContain(GREETING);
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain(EXAMPLES[0]);
  });
  it('shows the one chat bubble on renter and lister pages, and hides it on the admin portal and listing forms', () => {
    for (const path of ['/', '/listings/maple-loft', '/check', '/saved', '/my-listings', '/sources', '/sample-tour']) {
      const html = render(path);
      expect(html, path).toMatch(/<div class="ask-rentcheck">/);
      expect(html.match(/class="ask-rentcheck"/g), path).toHaveLength(1);
    }
    for (const path of ['/admin', '/listings/new', '/listings/maple-loft/edit']) expect(render(path), path).toMatch(/<div class="ask-rentcheck" hidden="">/);
  });
  it('shows a price-drop alert preview that is clearly not set', () => {
    const listing = marketFixtures.find(item => item.id === 'nb-och-66-sicard')!;
    const preview = { listing, price: listingPrice(listing), basis: 'per_bed' as const, below: 1100, current: 1200, saving: 'off' as const, emails: false };
    const card = (email: string | null, onSignIn?: () => void) => renderToString(<MemoryRouter><AlertPreviewCard preview={{ ...preview, email }} onSignIn={onSignIn} /></MemoryRouter>);
    const signedIn = card('renter.one@example.edu');
    expect(signedIn).toContain('Price-drop alert · Preview');
    expect(signedIn).toContain(`href="${listing.source?.url}"`);
    expect(signedIn).toContain('Starting at $2,400/month · $1,200 per bed');
    expect(signedIn).toContain('the listed rent drops below $1,100 per bed');
    expect(signedIn).toContain('renter.one@example.edu');
    expect(signedIn).toContain('Not set: saving alerts isn’t connected yet.');
    expect(signedIn).not.toContain('>Sign in or sign up</button>');
    const signedOut = card(null, () => undefined);
    expect(signedOut).toContain('Not sent: email delivery isn’t switched on yet');
    expect(signedOut).not.toContain('Your verified email, after you sign in');
    expect(signedOut).toContain('>Sign in or sign up</button>'); // the dialog offers both journeys
  });
  it('names an alert’s place by its street address, and promises an email only when emails are sent', () => {
    const named = { ...demoListings[0], title: '2 bedroom apartment', address: '42 Maple Street' };
    const base = { listing: named, price: listingPrice(named), basis: 'total' as const, below: 1800, current: 2000, email: 'renter.one@example.edu', saving: 'saveable' as const };
    const html = (emails: boolean, save?: { status: 'saved' }) => renderToString(<MemoryRouter><AlertPreviewCard preview={{ ...base, emails }} onSave={() => undefined} save={save} /></MemoryRouter>);
    expect(html(false)).toContain('>42 Maple Street</a>');
    expect(html(false)).not.toContain('>2 bedroom apartment</a>');
    expect(html(true)).toContain('<dt>Email when</dt>');
    expect(html(true)).toContain('<dt>Send to</dt><dd>renter.one@example.edu</dd>');
    expect(html(true)).not.toContain('isn’t switched on');
    expect(html(true, { status: 'saved' })).toContain('We’ll email you if the listed rent drops.');
    expect(html(false, { status: 'saved' })).toContain('Alert saved. Email delivery isn’t enabled yet.');
  });
  describe('saving a price-drop alert', () => {
    const posted = { ...demoListings[0], id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: 'Sunny apartment', price: 2000, beds: 3 };
    const preview = { listing: posted, price: listingPrice(posted), basis: 'total' as const, below: null, current: 2000, email: 'renter.one@example.edu', saving: 'saveable' as const, emails: false };
    const card = (props: Partial<Parameters<typeof AlertPreviewCard>[0]>) =>
      renderToString(<MemoryRouter><AlertPreviewCard preview={preview} onSave={() => undefined} {...props} /></MemoryRouter>);

    it('offers to save a posted listing’s alert, still marked not saved', () => {
      const html = card({});
      expect(html).toContain('Price-drop alert · Preview');
      expect(html).toContain('Not saved yet.');
      expect(html).toContain('Email delivery isn’t switched on yet, so you won’t get an email when the rent drops.');
      expect(html).toContain('Not sent: email delivery isn’t switched on yet');
      expect(html).not.toContain('Send to');
      expect(html).toContain('>Save alert</button>');
      expect(html).toContain('renter.one@example.edu');
      expect(html).not.toContain('Alert saved');
    });
    it('disables the button while saving, so one click saves once', () => {
      expect(card({ save: { status: 'saving' } })).toMatch(/<button[^>]*disabled=""[^>]*>Saving…<\/button>/);
    });
    it('shows a failed save with a retry and no claim that it saved', () => {
      const html = card({ save: { status: 'error', error: 'Couldn’t reach RentCheck. Check your connection and try again.' } });
      expect(html).toContain('role="alert"');
      expect(html).toContain('Couldn’t reach RentCheck. Check your connection and try again.');
      expect(html).toContain('>Try again</button>');
      expect(html).not.toContain('Alert saved');
    });
    it('says it’s saved only after a successful save, and links to turning it off', () => {
      const html = card({ save: { status: 'saved' } });
      expect(html).toContain('Price-drop alert · Saved');
      expect(html).toContain('Alert saved. Email delivery isn’t enabled yet.');
      expect(html).toContain('href="/saved#price-alerts"');
      expect(html).not.toContain('Save alert');
    });
    it('keeps bundled market listings as previews with no save button', () => {
      const market = marketFixtures.find(item => item.id === 'nb-och-66-sicard')!;
      const html = card({ preview: { ...preview, listing: market, price: listingPrice(market), saving: 'market' } });
      expect(html).toContain('Not set: alerts for listings from other sites stay in preview until their prices refresh from the source.');
      expect(html).not.toContain('Save alert');
      expect(html).not.toContain('>Sign in</button>');
    });
    it('lists saved alerts with a way to turn each off', () => {
      const alerts = [{ id: 'alert-1', listing_id: posted.id, basis: 'per_bed' as const, threshold: 650, created_at: '2026-12-04T15:00:00Z' }];
      const list = (status: 'ready' | 'loading' | 'error', items = alerts) => renderToString(<MemoryRouter><SavedAlertsList alerts={items} status={status} listings={[posted]} onRetry={() => undefined} onTurnOff={async () => undefined} /></MemoryRouter>);
      const html = list('ready');
      expect(html).toContain('id="price-alerts"');
      expect(html).toContain('Email delivery isn’t enabled yet');
      expect(html).toContain('Sunny apartment');
      expect(html).toContain('Alert when the listed rent drops below $650 per bed');
      expect(html).not.toContain('Email when');
      expect(html).toContain('aria-label="Turn off the alert for Sunny apartment"');
      expect(list('ready', [])).toContain('No price-drop alerts yet.');
      expect(list('error')).toContain('We couldn’t load your alerts.');
    });
  });
  it('opens the chat with the greeting, runnable examples and a labelled close button', () => {
    const html = renderToString(<MemoryRouter><RentalSearchChat session={new ChatSession({ listings: demoListings, accountId: null, account: null, interpret: () => ({}) })} listings={demoListings} headingId="chat-heading" onClose={() => undefined} /></MemoryRouter>);
    expect(html).toContain('<h2 id="chat-heading">Ask RentCheck</h2>');
    expect(html).toContain(GREETING);
    for (const example of EXAMPLES) expect(html).toContain(`>${example}</button>`);
    expect(html).toContain('aria-label="Close Ask RentCheck"');
  });
  it('links imported cards to their detail pages and keeps the original source accessible', () => {
    const browse = render('/?source=imported');
    const links = browse.matchAll(/href="(\/listings\/imported\/[^"]+)"/g);
    const paths = Array.from(links, match => match[1]);
    expect(paths.length).toBeGreaterThan(1);
    const listing = demoCatalog.find(row => paths.includes(importedListingPath(row)))!;
    const detail = render(importedListingPath(listing));
    expect(detail).toContain('Imported listing');
    expect(detail).toContain(importedTitle(listing));
    expect(detail).toContain(`href="${sourceLink(listing.source_url)}"`);
    expect(detail).toContain('Check this price');
    expect(detail).not.toContain('Contact the owner');
  });
  it('still opens old imported bookmarks and handles missing imported listings', () => {
    const listing = demoCatalog.find(row => row.source === 'property_site' && isBrowsableImport(row))!;
    expect(render(`/listings/nb-${listing.source_id.replace(/^site-/, '')}`)).toContain(importedTitle(listing));
    expect(render('/listings/imported/property_site/missing')).toContain('This listing is unavailable');
  });
  it('shows supplied imported listing facts without inventing missing values', () => {
    const renderCard = (facts: Pick<(typeof demoCatalog)[number], 'bedrooms' | 'bathrooms' | 'square_feet'>) =>
      renderToString(<MemoryRouter><ImportedCard listing={{ ...demoCatalog[0], ...facts }} returnTo="/" /></MemoryRouter>);
    const complete = renderCard({ bedrooms: 0, bathrooms: 1.5, square_feet: 1020 }).replaceAll('<!-- -->', '');
    expect(complete).toContain('Studio');
    expect(complete).toContain('1.5 baths');
    expect(complete).toContain('1,020 sqft');
    const partial = renderCard({ bedrooms: 2, bathrooms: null, square_feet: null });
    expect(partial).toContain('2 beds');
    expect(partial).not.toContain('sqft');
    expect(renderCard({ bedrooms: null, bathrooms: null, square_feet: null })).toContain('Beds, baths, and size not listed');
  });
  it('opens every sample listing directly and handles missing listings', () => {
    for (const item of demoListings) {
      const html = render(`/listings/${item.id}`);
      expect(html).toContain(item.address);
      expect(html).toContain('Contact the owner');
    }
    expect(render('/listings/missing')).toContain('This door has closed.');
  });
  it('gates saved places, posting, and management behind sign-in', () => {
    expect(render('/saved')).toContain('Make room for your favorites.');
    expect(render('/listings/new')).toContain('Sign in to get started');
    expect(render('/my-listings')).toContain('Let’s get you settled in.');
  });
  it('shows a signed-in user the post form and their saved places', () => {
    signIn();
    const form = render('/listings/new');
    expect(form).toContain('Publish your place');
    const photoInputs = (form.match(/<input\b[^>]*>/g) ?? [])
      .filter((input) => input.includes('type="file"'));
    expect(photoInputs).toHaveLength(2);
    expect(photoInputs[0]).toContain('capture="environment"');
    expect(photoInputs[1]).toContain('multiple=""');
    localStorage.setItem('rentcheck-saved-v1', JSON.stringify(['maple-loft']));
    const html = render('/saved');
    expect(html).toContain(demoListings[0].title);
    expect(html).not.toContain(demoListings[1].title);
  });
  it('blocks editing someone else’s place and shows only owned listings', () => {
    signIn();
    expect(render('/listings/maple-loft/edit')).toContain('This listing isn’t yours to edit.');
    localStorage.setItem('rentcheck-listings-v1', JSON.stringify(demoListings.map((item, index) => index === 0 ? { ...item, owner_id: DEMO_USER_ID } : item)));
    expect(render('/listings/maple-loft/edit')).toContain('Save changes');
    const html = render('/my-listings');
    expect(html).toContain(demoListings[0].title);
    expect(html).not.toContain(demoListings[1].title);
  });
  it('clearly labels demo sign-in without pretending to send an email', () => {
    const html = renderToString(<MemoryRouter><AppProvider><AuthModal /></AppProvider></MemoryRouter>);
    expect(html).toContain('Continue with demo account');
    expect(html).toContain('No email is sent.');
  });
});

describe('which listing the chat is told is open', () => {
  it('is the posted listing on its page, the source:id of an imported one, and nothing elsewhere', () => {
    const id = 'a935825e-a471-4f31-950d-d95ce878f315';
    expect(pageListingId(`/listings/${id}`)).toBe(id);
    expect(pageListingId('/listings/imported/och/66-sicard')).toBe('och:66-sicard');
    for (const path of ['/', '/saved', '/my-listings', '/listings/new', `/listings/${id}/edit`, '/check', '/tour-studio']) expect(pageListingId(path), path).toBeNull();
  });
});
