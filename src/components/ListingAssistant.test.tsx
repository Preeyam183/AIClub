import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { demoListings } from '../data/demo';
import type { SceneFacts } from '../lib/sceneFacts';
import { ListingAssistant } from './ListingAssistant';

const account = vi.hoisted(() => ({ user: null as { id: string } | null }));
vi.mock('../context/AppContext', () => ({ useApp: () => ({ user: account.user, setAuthOpen: vi.fn() }) }));
vi.mock('../lib/supabase', () => ({ isDemo: false, supabase: null }));

const sampleFacts: SceneFacts = {
  scale: 'metric',
  rooms: [{ id: 'bedroom', label: 'Bedroom', width: 4, length: 3, area: 12, center: [0, 0, 0] }],
  objects: [],
};

function sampleChat(facts: SceneFacts | null) {
  return renderToString(<ListingAssistant listing={demoListings[0]} facts={facts} tourAvailable sampleTour onHighlight={() => {}} />);
}

describe('sample tour chat', () => {
  it('offers sign-in and waits for the model before rendering the composer', () => {
    account.user = null;
    expect(sampleChat(sampleFacts)).toContain('Sign in to chat with Gemini');

    account.user = { id: 'signed-in-renter' };
    const loading = sampleChat(null);
    expect(loading).toContain('wait for it to load');
    expect(loading).not.toContain('aria-label="Ask"');
  });

  it('offers sample questions to signed-in users without requiring a published listing ID', () => {
    account.user = { id: 'signed-in-renter' };
    const loaded = sampleChat(sampleFacts);
    expect(loaded).toContain('aria-label="Ask"');
    expect(loaded).toContain('Which room is the biggest?');
    expect(loaded).not.toContain('Is this a fair price?');
  });
});
