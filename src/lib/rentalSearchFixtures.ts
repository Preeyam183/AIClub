import type { Listing } from '../types';

type OfferDetails = {
  area?: string;
  outsideCollegeAve?: boolean;
  basis?: 'per_unit' | 'per_room';
  max?: number;
  perBed?: number;
};

function offer(id: string, title: string, address: string, price: number, beds: number, {
  area = 'College Ave', outsideCollegeAve = false, basis = 'per_unit', max, perBed,
}: OfferDetails = {}): Listing {
  return {
    id, title, address, price, beds, neighborhood: area, owner_id: 'market',
    city: 'New Brunswick', state: 'NJ', description: '', baths: 1, sqft: 0,
    listing_type: 'Lease', available_from: '', available_to: null, amenities: [],
    images: [], host_name: 'Example catalog', status: 'published', created_at: '2026-12-01',
    source: {
      name: 'Example catalog', tier: 2, url: `https://example.test/offers/${id}`,
      collectedOn: '2026-12-01', priceBasis: basis, priceMax: max ?? null, pricePerBed: perBed ?? null,
      incomeRestricted: false, nearestCampus: outsideCollegeAve ? null : 'College Ave',
    },
  };
}

// Fixed prices and identifiers for conversation tests. The catalog can change independently.
export const marketFixtures = [
  offer('catalog-college-one-bedroom', 'One bedroom near College Ave', '1 College Avenue', 1650, 1),
  offer('catalog-cook-studio', 'Studio near Cook campus', '1 Dudley Road', 1400, 0,
    { area: 'Cook/Douglass', outsideCollegeAve: true }),
  offer("nb-och-205-easton", "2-bedroom at 205 Easton Ave", "205 Easton Ave", 2100, 2,
    { area: "Easton Ave", max: 3420, perBed: 1050 }),
  offer("nb-och-66-sicard", "2-bedroom at 66 Sicard St", "66 Sicard St", 2400, 2,
    { max: 2700, perBed: 1200 }),
  offer("nb-och-socam-290", "Room at SoCam 290", "290 George St", 1014, -1,
    { area: "George St", basis: "per_room", max: 2638 }),
  offer("nb-och-73-huntington", "Room at 73 Huntington St", "73 Huntington St", 982, 4,
    { basis: "per_room", max: 7314 }),
  offer("nb-och-29-richardson", "Room at 29 Richardson St", "29 Richardson St", 939, -1,
    { basis: "per_room", max: 7512 }),
  offer("nb-och-79-huntington", "Room at 79 Huntington St", "79 Huntington St", 700, -1,
    { basis: "per_room", max: 8950 }),
  offer("nb-och-59-huntington", "Room at 59 Huntington St", "59 Huntington St", 600, -1,
    { basis: "per_room", max: 4868 }),
  offer("nb-rc-15-hale", "5-bedroom at 15 Hale St", "15 Hale St", 4249, 5,
    { area: "New Brunswick", outsideCollegeAve: true, perBed: 849.8 }),
  offer("nb-std-derby-D4-shared", "Room at The Standard", "90 New St", 899, 4,
    { area: "New St", basis: "per_room" }),
  offer("nb-std-derby-D3-shared", "Room at The Standard", "90 New St", 909, 4,
    { area: "New St", basis: "per_room" }),
  offer("nb-verve-88-easton", "Room at Verve", "88 Easton Ave", 1159, -1,
    { area: "Easton Ave", basis: "per_room" }),
  offer("nb-premier-15-union-st-two-bedroom", "2-bedroom at 15 Union St", "15 Union St", 2600, 2,
    { area: "Union St", perBed: 1300 }),
  offer("nb-premier-205-easton-ave-penthouse-studio", "Studio at 205 Easton Ave", "205 Easton Ave", 2200, 0,
    { area: "Easton Ave", perBed: 2200 }),
  offer("nb-premier-205-easton-ave-premium-one-bedroom-with-bonus-den", "1-bedroom at 205 Easton Ave", "205 Easton Ave", 2550, 1,
    { area: "Easton Ave", perBed: 2550 }),
  offer("nb-premier-205-easton-ave-two-bedroom", "2-bedroom at 205 Easton Ave", "205 Easton Ave", 3600, 2,
    { area: "Easton Ave", perBed: 1800 }),
  offer("nb-premier-276-hamilton-st-jr-studio", "Studio at 276 Hamilton St", "276 Hamilton St", 1210, 0,
    { area: "Hamilton St", perBed: 1210 }),
  offer("nb-och-130-easton-0br", "Studio at 130 Easton", "130 Easton Ave", 1600, 0,
    { area: "Easton Ave", perBed: 1600 }),
  offer("nb-och-130-easton-2br", "2-bedroom at 130 Easton", "130 Easton Ave", 2000, 2,
    { area: "Easton Ave", perBed: 1000 }),
  offer("nb-och-130-easton-3br", "3-bedroom at 130 Easton", "130 Easton Ave", 3200, 3,
    { area: "Easton Ave", perBed: 1066.67 }),
  offer("nb-p4s-93-easton", "Room at 93 Easton Ave", "93 Easton Ave", 650, 4,
    { area: "Easton Ave", basis: "per_room", max: 885 }),
  offer("nb-acom-10-landing-2br", "2-bedroom at 10 Landing Lane", "10 Landing Ln", 2270, 2,
    { area: "Easton Ave", perBed: 1135 }),
  offer("nb-forrent-53-carman-5br", "5-bedroom at 53 Carman St", "53 Carman St", 4000, 5,
    { area: "New Brunswick", outsideCollegeAve: true, perBed: 800 }),
];
