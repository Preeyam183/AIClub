import { beforeAll, describe, expect, it } from 'vitest';
import { demoListings } from '../data/demo';
import { answerQuestion, metres } from './assistant';
import { loadGlbScene } from './glbTestUtils';
import { extractSceneFacts } from './sceneFacts';
import type { SceneFacts } from './sceneFacts';

const facts: Record<string, SceneFacts> = {};
const listing = (id: string) => demoListings.find(item => item.id === id)!;
const ask = (id: string, question: string) => answerQuestion(question, { listing: listing(id), facts: facts[id] });

beforeAll(async () => {
  for (const item of demoListings) {
    facts[item.id] = extractSceneFacts(await loadGlbScene(new URL(`../../public/tours/${item.id}.glb`, import.meta.url)));
  }
});

describe('demo tours carry measurable rooms and furniture', () => {
  it('ships a labelled, metric tour for every demo listing', () => {
    for (const item of demoListings) {
      const f = facts[item.id];
      expect(f.scale).toBe('metric');
      expect(f.rooms.length).toBeGreaterThanOrEqual(3);
      expect(f.objects.every(o => o.roomId && f.rooms.some(r => r.id === o.roomId))).toBe(true);
      const bedrooms = f.rooms.filter(r => /bedroom/i.test(r.label)).length;
      expect(bedrooms).toBe(item.beds); // a studio has none
    }
  });

  it('measures rooms from their floors and furniture from its own frame', () => {
    const maple = facts['maple-loft'];
    const living = maple.rooms.find(r => r.id === 'living-room')!;
    expect([living.width, living.length, living.area]).toEqual([5.2, 4.4, 22.9]);
    const couch = maple.objects.find(o => o.category === 'sofa')!;
    expect(couch.width).toBeCloseTo(2.35, 2);
    // the wardrobe is rotated 90°, but its width stays its long side
    const wardrobe = maple.objects.find(o => /wardrobe/i.test(o.label))!;
    expect(wardrobe.width).toBeCloseTo(1.0, 2);
    expect(wardrobe.depth).toBeCloseTo(0.6, 1);
  });
});

describe('assistant answers spatial questions with exact numbers', () => {
  it('compares two rooms and says by how much', () => {
    const reply = ask('maple-loft', 'Is the living room bigger than the bedroom? By how many meters?');
    expect(reply.kind).toBe('answer');
    expect(reply.text).toMatch(/^Yes\. The living room is 8\.5 m² \(91 sq ft\) bigger than the bedroom, about 59% more/);
    expect(reply.text).toContain('1.2 m (3′ 11″) longer');
    expect(reply.highlight).toEqual(['living-room', 'bedroom']);
  });

  it('says no when the comparison is the other way round', () => {
    const reply = ask('park-apartment', 'is the second bedroom larger than the primary bedroom?');
    expect(reply.text).toMatch(/^No, it's the other way around\. The primary bedroom is 5\.4 m²/);
  });

  it('sizes furniture and compares furniture', () => {
    expect(ask('maple-loft', 'How long is the couch?').text).toBe('Couch (living room): 2.35 m (7′ 9″) wide, 0.95 m (3′ 1″) deep, 0.76 m (2′ 6″) tall.');
    const reply = ask('maple-loft', 'is the couch bigger than the bed?');
    expect(reply.text).toMatch(/^No\. The queen bed is/);
    expect(reply.highlight).toEqual(['living-room-couch', 'bedroom-bed']);
  });

  it('compares furniture with a room and checks the balcony', () => {
    expect(ask('maple-loft', 'how much of the living room does the couch take up compared to the room').text).toMatch(/^The couch takes up 2\.2 m² .*about 10% of the living room/);
    expect(ask('river-house', 'is the balcony big enough for a table').text).toMatch(/^Yes, it fits\. A 4-seat dining table/);
  });

  it('checks whether standard furniture fits', () => {
    expect(ask('college-avenue', 'Will a queen bed fit in the bedroom?').text).toMatch(/^Yes, it fits\. A queen bed is 1\.52 m/);
    expect(ask('george-studio', 'would a king bed fit in the kitchen?').text).toMatch(/^Only if you clear space\./);
    expect(ask('college-avenue', 'will a king bed fit in the bathroom?').text).toMatch(/^Probably not\./);
    expect(ask('park-apartment', 'is there room for a queen bed in the third bedroom').highlight).toEqual(['third-bedroom']);
  });

  it('ranks rooms and handles studios and plurals', () => {
    expect(ask('river-house', 'which room is the biggest?').text).toMatch(/^The living room is the biggest at 25\.8 m²/);
    expect(ask('george-studio', 'what is the smallest room').text).toMatch(/^The bathroom is the smallest at 5\.7 m²/);
    expect(ask('george-studio', 'how big is the studio?').highlight).toEqual(['main-room']);
    expect(ask('park-apartment', 'how big are the bedrooms?').highlight).toEqual(['primary-bedroom', 'second-bedroom', 'third-bedroom']);
  });

  it('answers listing questions without the tour, and refuses to guess sizes it cannot measure', () => {
    const noTour = { listing: listing('maple-loft'), facts: { scale: 'unverified' as const, rooms: [], objects: [] } };
    expect(answerQuestion('Are pets allowed?', noTour).text).toMatch(/^Yes, the listing says it’s pet friendly/);
    expect(answerQuestion('How big is the bedroom?', noTour).text).toContain('hasn’t been labelled');
    expect(answerQuestion('How big is the bedroom?', { ...noTour, facts: null }).text).toContain('Open the 3D tour');
    expect(answerQuestion('what is the meaning of life', noTour).kind).toBe('unknown');
  });

  it('never states metres for an unverified-scale tour', () => {
    const relative = { ...facts['maple-loft'], scale: 'unverified' as const };
    const reply = answerQuestion('is the living room bigger than the bedroom', { listing: listing('maple-loft'), facts: relative });
    expect(reply.text).toContain('1.6×');
    expect(reply.text).not.toMatch(/\d m²/);
  });

  it('formats metric with feet and inches', () => {
    expect(metres(2.35)).toBe('2.35 m (7′ 9″)');
    expect(metres(3)).toBe('3 m (9′ 10″)');
  });
});
