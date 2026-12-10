import { describe, expect, it } from 'vitest';
import { readMeta, unitLabel, writeMeta } from './listingMeta';
import { fillPending, PENDING } from './photos';

describe('listing meta', () => {
  it('round-trips unit type, utilities, cost, and custom amenities', () => {
    const stored = writeMeta({ unitType: 'Shared room (double)', utilities: ['Electric', 'Gas', 'Heat', 'Water & sewer', 'Snow removal'], utilityCost: 60, amenities: ['Furnished', 'Bike storage', 'bike storage'] });
    expect(stored).toContain('Utilities included');
    const meta = readMeta(stored);
    expect(meta.unitType).toBe('Shared room (double)');
    expect(meta.utilities).toEqual(['Electric', 'Gas', 'Heat', 'Water & sewer', 'Snow removal']);
    expect(meta.utilityCost).toBe(60);
    expect(meta.amenities).toEqual(['Furnished', 'Bike storage', 'Utilities included']);
    expect(unitLabel({ amenities: stored, beds: 3 })).toBe('Double room');
  });
  it('leaves old listings alone', () => {
    expect(readMeta(['Furnished']).amenities).toEqual(['Furnished']);
    expect(unitLabel({ amenities: [], beds: 0 })).toBe('Studio');
  });
  it('keeps the chosen photo order when filling uploads', () => {
    expect(fillPending([PENDING + '1', 'a.jpg', PENDING + '0'], ['x', 'y'])).toEqual(['y', 'a.jpg', 'x']);
    expect(fillPending(['a.jpg'], ['x'])).toEqual(['a.jpg', 'x']);
  });
});
