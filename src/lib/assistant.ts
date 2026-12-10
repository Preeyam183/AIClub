import type { Listing } from '../types';
import type { ObjectFact, RoomFact, SceneFacts } from './sceneFacts';
import { fairPrice, pricePerBed, TIERS, tierOf } from './sources';

/**
 * "Ask about this place": answers questions about a listing and its 3D tour.
 *
 * Spatial questions (room sizes, furniture sizes, comparisons, will-it-fit) are answered
 * here, from measured tour facts, so the numbers are exact and work offline. Anything this
 * can't handle comes back as kind "unknown"; the UI can then ask the optional AI service.
 * Each answer names the rooms/objects it used in `highlight`, so the 3D view can show them.
 */
export type AssistantReply = { text: string; highlight: string[]; kind: 'answer' | 'unknown' };
export type AssistantContext = { listing: Listing; facts: SceneFacts | null; tourAvailable?: boolean; useSnapshot?: boolean };

const FT_PER_M = 3.28084;
const SQFT_PER_M2 = 10.7639;

export function metres(m: number) {
  const totalInches = Math.round(m * FT_PER_M * 12);
  const feet = Math.floor(totalInches / 12);
  const inches = totalInches % 12;
  return `${m.toFixed(2).replace(/\.?0+$/, '')} m (${feet}′${inches ? ` ${inches}″` : ''})`;
}
export function squareMetres(m2: number) {
  return `${m2.toFixed(1).replace(/\.0$/, '')} m² (${Math.round(m2 * SQFT_PER_M2)} sq ft)`;
}
const pct = (ratio: number) => `${Math.round((ratio - 1) * 100)}%`;
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const the = (label: string) => `the ${lower(label)}`;
const The = (label: string) => `The ${lower(label)}`;

// ---------------------------------------------------------------- matching
type Mention<T> = { item: T; index: number };

const ROOM_WORDS: { pattern: RegExp; match: (r: RoomFact) => boolean; rank?: (r: RoomFact) => number }[] = [
  { pattern: /\b(primary|master|main|biggest|largest)\s+bed\s?rooms?\b/, match: r => /bedroom/i.test(r.label), rank: r => (/primary/i.test(r.label) ? 0 : 1) },
  { pattern: /\b(second|2nd|guest|other|smaller)\s+bed\s?rooms?\b/, match: r => /second/i.test(r.label) },
  { pattern: /\b(third|3rd|smallest)\s+bed\s?rooms?\b/, match: r => /third/i.test(r.label) },
  { pattern: /\bbed\s?rooms?\b/, match: r => /bedroom/i.test(r.label), rank: r => (/primary/i.test(r.label) ? 0 : 1) },
  { pattern: /\b(living\s?(room|area|space)?|lounge|family room|sitting room)\b/, match: r => /living|main room/i.test(r.label) },
  { pattern: /\b(main room|studio)\b/, match: r => /main room|living/i.test(r.label) },
  { pattern: /\b(kitchen(ette)?|dining( room| area)?)\b/, match: r => /kitchen|dining/i.test(r.label) },
  { pattern: /\b(bath\s?rooms?|washroom|restroom|toilet room|bath)\b/, match: r => /bath/i.test(r.label) },
  { pattern: /\b(balcony|patio|terrace|deck)\b/, match: r => /balcony|patio|terrace/i.test(r.label) },
];

function findRooms(q: string, rooms: RoomFact[]): Mention<RoomFact>[] {
  const found: Mention<RoomFact>[] = [];
  const taken: [number, number][] = [];
  for (const word of ROOM_WORDS) {
    const re = new RegExp(word.pattern.source, 'g');
    for (const m of q.matchAll(re)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (taken.some(([a, b]) => start < b && end > a)) continue;
      let candidates = rooms.filter(word.match);
      if (!candidates.length) continue;
      if (word.rank) candidates = [...candidates].sort((a, b) => word.rank!(a) - word.rank!(b));
      // "bedrooms" (plural) on its own refers to all of them
      const plural = /rooms\b/.test(m[0]) && !/(primary|master|main|second|third|2nd|3rd|guest|other|smaller|smallest|biggest|largest)/.test(m[0]);
      for (const item of plural ? candidates : candidates.slice(0, 1)) {
        if (!found.some(f => f.item.id === item.id)) found.push({ item, index: start });
      }
      taken.push([start, end]);
    }
  }
  return found.sort((a, b) => a.index - b.index);
}

const OBJECT_WORDS: { pattern: RegExp; match: (o: ObjectFact) => boolean }[] = [
  { pattern: /\bcoffee\s+table\b/, match: o => /coffee table/i.test(o.label) },
  { pattern: /\b(dining\s+table|kitchen\s+table|table)\b/, match: o => /dining table|bistro/i.test(o.label) },
  { pattern: /\b(couch|sofa|loveseat|sectional|settee)\b/, match: o => o.category === 'sofa' },
  { pattern: /\b(desk\s+chair|office\s+chair)\b/, match: o => /desk chair/i.test(o.label) },
  { pattern: /\b(armchair|accent chair|lounge chair)\b/, match: o => /armchair/i.test(o.label) },
  { pattern: /\bdining\s+chairs?\b/, match: o => /dining chairs/i.test(o.label) },
  { pattern: /\bdesk\b/, match: o => o.category === 'desk' },
  { pattern: /\b(bed|mattress)\b(?!\s?room)/, match: o => o.category === 'bed' },
  { pattern: /\b(dresser|chest of drawers)\b/, match: o => /dresser/i.test(o.label) },
  { pattern: /\b(wardrobe|closet|armoire)\b/, match: o => /wardrobe/i.test(o.label) },
  { pattern: /\b(nightstand|bedside table)\b/, match: o => /nightstand/i.test(o.label) },
  { pattern: /\b(fridge|refrigerator)\b/, match: o => /fridge/i.test(o.label) },
  { pattern: /\b(stove|oven|range|cooktop)\b/, match: o => /stove/i.test(o.label) },
  { pattern: /\b(counter|countertop|kitchen counter)s?\b/, match: o => /counter/i.test(o.label) },
  { pattern: /\b(bath\s?tub|tub|shower)\b/, match: o => /bathtub/i.test(o.label) },
  { pattern: /\btoilet\b/, match: o => /toilet/i.test(o.label) },
  { pattern: /\b(vanity|sink)\b/, match: o => /vanity/i.test(o.label) },
  { pattern: /\b(tv|television|tv stand|media console)\b/, match: o => /tv stand/i.test(o.label) },
  { pattern: /\b(bookshelf|bookcase|shelf|shelves)\b/, match: o => /bookshelf/i.test(o.label) },
  { pattern: /\b(rug|carpet)\b/, match: o => /rug/i.test(o.label) },
  { pattern: /\bplants?\b/, match: o => /plant/i.test(o.label) },
];

function findObjects(q: string, objects: ObjectFact[], inRooms: RoomFact[]): Mention<ObjectFact>[] {
  const found: Mention<ObjectFact>[] = [];
  const taken: [number, number][] = [];
  const roomIds = new Set(inRooms.map(r => r.id));
  for (const word of OBJECT_WORDS) {
    const re = new RegExp(word.pattern.source, 'g');
    for (const m of q.matchAll(re)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (taken.some(([a, b]) => start < b && end > a)) continue;
      let candidates = objects.filter(word.match);
      if (!candidates.length) continue;
      const scoped = candidates.filter(o => o.roomId && roomIds.has(o.roomId));
      if (scoped.length) candidates = scoped;
      // prefer the biggest one (e.g. the primary bed) when a word matches several
      candidates = [...candidates].sort((a, b) => b.width * b.depth - a.width * a.depth);
      if (!found.some(f => f.item.id === candidates[0].id)) found.push({ item: candidates[0], index: start });
      taken.push([start, end]);
    }
  }
  return found.sort((a, b) => a.index - b.index);
}

// Standard sizes for "will a ___ fit" questions (width × length in metres).
const STANDARD_ITEMS: { pattern: RegExp; label: string; w: number; l: number; room: RegExp }[] = [
  { pattern: /\bcal(ifornia)?\s*king\b/, label: 'California king bed', w: 1.83, l: 2.13, room: /bedroom|main room/i },
  { pattern: /\bking(\s+size)?(\s+bed)?\b/, label: 'king bed', w: 1.93, l: 2.03, room: /bedroom|main room/i },
  { pattern: /\bqueen(\s+size)?(\s+bed)?\b/, label: 'queen bed', w: 1.52, l: 2.03, room: /bedroom|main room/i },
  { pattern: /\b(full|double)(\s+size)?\s+bed\b/, label: 'full bed', w: 1.37, l: 1.91, room: /bedroom|main room/i },
  { pattern: /\b(twin|single)(\s+xl)?(\s+bed)?\b/, label: 'twin bed', w: 0.97, l: 1.91, room: /bedroom|main room/i },
  { pattern: /\b(sectional)\b/, label: 'sectional couch', w: 2.8, l: 1.7, room: /living|main room/i },
  { pattern: /\b(couch|sofa)\b/, label: 'standard 3-seat couch', w: 2.1, l: 0.9, room: /living|main room/i },
  { pattern: /\b(desk)\b/, label: 'standard desk', w: 1.2, l: 0.6, room: /bedroom|main room|living/i },
  { pattern: /\b(dining table|table)\b/, label: '4-seat dining table', w: 1.2, l: 0.8, room: /kitchen|dining|living|main room/i },
  { pattern: /\b(piano)\b/, label: 'upright piano', w: 1.5, l: 0.6, room: /living|main room/i },
];

// ---------------------------------------------------------------- answers
const FLOOR_ITEMS = (o: ObjectFact) => o.category !== 'rug' && o.category !== 'railing';

function describeRoom(room: RoomFact, facts: SceneFacts) {
  const inside = facts.objects.filter(o => o.roomId === room.id && FLOOR_ITEMS(o)).map(o => lower(o.label));
  return `${room.label}: ${metres(room.width)} × ${metres(room.length)}, about ${squareMetres(room.area)}.`
    + (inside.length ? ` In it: ${inside.join(', ')}.` : '');
}

function describeObject(object: ObjectFact, facts: SceneFacts) {
  const room = facts.rooms.find(r => r.id === object.roomId);
  return `${object.label}${room ? ` (${lower(room.label)})` : ''}: ${metres(object.width)} wide, ${metres(object.depth)} deep, ${metres(object.height)} tall.`;
}

function freeFloor(room: RoomFact, facts: SceneFacts) {
  const used = facts.objects.filter(o => o.roomId === room.id && FLOOR_ITEMS(o)).reduce((sum, o) => sum + o.width * o.depth, 0);
  return Math.max(0, room.area - used);
}

function compareRooms(a: RoomFact, b: RoomFact, facts: SceneFacts): string {
  const [big, small] = a.area >= b.area ? [a, b] : [b, a];
  const diff = big.area - small.area;
  if (facts.scale !== 'metric') {
    return `${The(big.label)} looks about ${(big.area / small.area).toFixed(1)}× the floor area of ${the(small.label)}. This tour's scale isn't verified, so I can't give exact metres.`;
  }
  if (diff < 0.3) return `They're about the same size: ${the(a.label)} is ${squareMetres(a.area)} and ${the(b.label)} is ${squareMetres(b.area)}.`;
  const yes = a === big ? 'Yes. ' : `No, it's the other way around. `;
  const lengthGap = big.width - small.width;
  const widthGap = big.length - small.length;
  return `${yes}${The(big.label)} is ${squareMetres(diff)} bigger than ${the(small.label)}, about ${pct(big.area / small.area)} more floor space `
    + `(${squareMetres(big.area)} vs ${squareMetres(small.area)}).`
    + ` Wall to wall it's ${metres(big.width)} × ${metres(big.length)} against ${metres(small.width)} × ${metres(small.length)}`
    + (lengthGap > 0.05 || widthGap > 0.05
      ? `, so ${[lengthGap > 0.05 ? `${metres(lengthGap)} longer` : '', widthGap > 0.05 ? `${metres(widthGap)} wider` : ''].filter(Boolean).join(' and ')}.`
      : '.');
}

function compareObjects(a: ObjectFact, b: ObjectFact, facts: SceneFacts): string {
  const fa = a.width * a.depth;
  const fb = b.width * b.depth;
  const [big, small] = fa >= fb ? [a, b] : [b, a];
  if (facts.scale !== 'metric') return `${The(big.label)} looks bigger than ${the(small.label)}. This tour's scale isn't verified, so I can't give exact sizes.`;
  const yes = a === big ? 'Yes. ' : `No. `;
  return `${yes}${The(big.label)} is ${metres(big.width)} × ${metres(big.depth)}; ${the(small.label)} is ${metres(small.width)} × ${metres(small.depth)}. `
    + `That's ${metres(big.width - small.width)} longer and ${pct((big.width * big.depth) / (small.width * small.depth))} more footprint.`;
}

function compareObjectToRoom(o: ObjectFact, r: RoomFact) {
  const share = (o.width * o.depth) / r.area;
  return `${The(o.label)} takes up ${squareMetres(o.width * o.depth)}, about ${Math.round(share * 100)}% of ${the(r.label)}'s ${squareMetres(r.area)}. `
    + `It's ${metres(o.width)} long against a ${metres(r.width)} wall.`;
}

function fitCheck(item: (typeof STANDARD_ITEMS)[number], room: RoomFact, facts: SceneFacts): string {
  if (facts.scale !== 'metric') return `This tour's scale isn't verified, so I can't check whether a ${item.label} fits in ${the(room.label)}.`;
  const clearance = 0.6;
  const fitsFootprint = (item.w + clearance <= room.width && item.l + clearance / 2 <= room.length)
    || (item.w + clearance <= room.length && item.l + clearance / 2 <= room.width);
  const need = item.w * item.l;
  const replaces = facts.objects.filter(o => o.roomId === room.id
    && o.category === (/bed/.test(item.label) ? 'bed' : /couch|sectional/.test(item.label) ? 'sofa' : /desk/.test(item.label) ? 'desk' : '_'));
  // floor left after the furniture shown, counting the piece it would replace as free
  const free = freeFloor(room, facts) + replaces.reduce((sum, o) => sum + o.width * o.depth, 0);
  const size = `A ${item.label} is ${metres(item.w)} × ${metres(item.l)}`;
  const roomSize = `${the(room.label)} is ${metres(room.width)} × ${metres(room.length)}`;
  if (!fitsFootprint) return `Probably not. ${size}, and ${roomSize}, which leaves less than 60 cm to walk around it.`;
  if (free < need * 1.6) {
    return `Only if you clear space. ${size} and ${roomSize}, so it's big enough on paper, but with the furniture shown only about ${squareMetres(free)} of floor is open and it needs ${squareMetres(need)} plus room to walk around.`;
  }
  return `Yes, it fits. ${size}; ${roomSize}, so there's at least 60 cm to walk around it`
    + (replaces.length ? `, in place of the ${replaces.map(o => lower(o.label)).join(', ')} shown now.` : `, and about ${squareMetres(free)} of floor is still open with the furniture shown.`)
    + ' Measure doors and hallways before moving day.';
}

const usd = (value: number) => `$${Math.round(value).toLocaleString('en-US')}`;

const OCCUPANT_WORDS: Record<number, string> = { 2: 'two', 3: 'three', 4: 'four', 5: 'five', 6: 'six', 7: 'seven', 8: 'eight', 9: 'nine', 10: 'ten' };
const COUNT_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const COUNT = '(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)';
const toCount = (word: string) => COUNT_WORDS[word] ?? Number(word);

/**
 * How many people the renter says would share: a number when they gave exactly one (1–10), 'unclear' when
 * they gave several, or one that can't be used, and undefined when they gave none. "Two roommates" alone
 * isn't counted: it could mean two people or three.
 */
export function statedOccupants(q: string): number | 'unclear' | undefined {
  const found: number[] = [];
  const add = (pattern: RegExp, count: (match: RegExpMatchArray) => number) => {
    for (const match of q.matchAll(pattern)) found.push(count(match));
  };
  add(new RegExp(`\\b${COUNT}\\s+of\\s+us\\b`, 'g'), m => toCount(m[1]));
  add(new RegExp(`\\b${COUNT}\\s+(?:people|persons?|tenants|occupants|adults|students)\\b`, 'g'), m => toCount(m[1]));
  add(new RegExp(`\\b${COUNT}\\s+ways?\\b`, 'g'), m => toCount(m[1]));
  add(/\b(?:me|i)\s+and\s+(?:a|an|my|our|one)\s+(?:friend|roommate|partner|girlfriend|boyfriend|sister|brother|classmate)\b/g, () => 2);
  add(new RegExp(`\\b(?:me|i)\\s+and\\s+${COUNT}\\s+(?:friends|roommates|others|classmates)\\b`, 'g'), m => toCount(m[1]) + 1);
  if (!found.length) return /\b(?:several|a few|couple)\b/.test(q) ? 'unclear' : undefined;
  const distinct = [...new Set(found)];
  return distinct.length === 1 && distinct[0] >= 1 && distinct[0] <= 10 ? distinct[0] : 'unclear';
}

function listingAnswer(q: string, listing: Listing, useSnapshot: boolean): AssistantReply | null {
  const has = (amenity: string) => listing.amenities.some(a => a.toLowerCase() === amenity.toLowerCase());
  const reply = (text: string): AssistantReply => ({ text, highlight: [], kind: 'answer' });
  const tier = tierOf(listing);
  const source = listing.source;

  if (/\b(legit|reliable|trust(worthy)?|scam|real|fake|verified|source|tier|where (is|does) (this|it) (come|from)|who (posted|listed))\b/.test(q)) {
    const where = source ? `This listing comes from ${source.name}, a Tier ${tier} source (${TIERS[tier].name.toLowerCase()}).` : `This place was posted directly on RentCheck, which makes it Tier 4 (unverified).`;
    const check = useSnapshot ? fairPrice(listing) : null;
    const price = check?.verdict === 'way_under' ? ` Its price is far below similar places, which is a common scam sign.` : '';
    const when = source ? ` We last checked its price on ${new Date(`${source.collectedOn}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}.` : '';
    return reply(`${where} ${TIERS[tier].blurb}${when}${price} Either way: see it in person, and never pay a deposit by Zelle, wire or gift card before signing a lease.`);
  }
  if (isPriceQuestion(q)) {
    const check = useSnapshot ? fairPrice(listing) : null;
    if (!check) return reply('I can’t price-check this one, because the number of bedrooms isn’t listed. Ask the owner how many bedrooms the rent covers.');
    const verdict = { way_under: 'way under market', good_deal: 'a good deal', fair: 'a fair price', above: 'a bit high', overpriced: 'overpriced' }[check.verdict];
    const diff = Math.round(Math.abs(check.ratio - 1) * 100);
    return reply(`It looks like ${verdict}: ${usd(check.perBed)} per bed against a typical ${usd(check.median)} for ${check.matchedOn} `
      + `(middle half ${usd(check.low)}–${usd(check.high)}, from ${check.count} listings in Tiers 1–3)`
      + (check.verdict === 'fair' ? '.' : `, about ${diff}% ${check.ratio < 1 ? 'below' : 'above'}.`)
      + (check.verdict === 'way_under' ? ' Prices this low can mean a scam, so view it in person before paying anything.' : ''));
  }
  // "How much each if two of us share this?" is a split too, once it names how many are sharing.
  if (/\b(per (bed|person|room|head)|split|each (person|roommate)|roommates?)\b/.test(q)
    || (/\b(each|share|shared|sharing|pay)\b/.test(q) && statedOccupants(q) !== undefined)) {
    if (source?.priceBasis === 'per_room') return reply(`This is already priced per bed: ${usd(listing.price)} a month each.`);
    // People sharing is a different question from bedrooms: use the number the renter gave, if they gave one.
    const people = statedOccupants(q);
    if (typeof people === 'number') {
      const each = (rent: number) => `${Number.isInteger(rent / people) ? '' : 'about '}${usd(rent / people)}`;
      const range = source?.priceMax && source.priceMax > listing.price
        ? ` That uses the starting price; the listing goes up to ${usd(source.priceMax)} a month depending on the unit, which would be ${each(source.priceMax)} per person.` : '';
      return reply(people === 1
        ? `For one person it’s the full ${usd(listing.price)} a month.${range ? ` The listing goes up to ${usd(source!.priceMax!)} a month depending on the unit.` : ''}`
        : `${usd(listing.price)} split equally between ${OCCUPANT_WORDS[people] ?? people} people is ${each(listing.price)} per person per month, assuming the landlord permits ${OCCUPANT_WORDS[people] ?? people} occupants.${range}`);
    }
    const ask = ` Tell me how many people would share it and I’ll split the rent.`;
    if (people === 'unclear') return reply(`I found more than one number of people in that, or one I can’t use.${ask}`);
    const perBed = pricePerBed(listing);
    if (perBed == null) return reply(`The listing doesn’t say how many bedrooms there are, so I can’t split the rent by bedroom.${ask}`);
    // A studio has no bedrooms to split by, so it is never described as a one-bedroom.
    if (listing.beds === 0) return reply(`This is a studio at ${usd(listing.price)} a month.${ask}`);
    return reply(listing.beds === 1
      ? `This one-bedroom is ${usd(listing.price)} a month.${ask}`
      : `${usd(listing.price)} across ${listing.beds} bedrooms is about ${usd(perBed)} per bedroom, which is per person if each of you takes one.${ask}`);
  }
  if (/\b(rent|price|cost|how much (is it|per month|a month|does it cost)|monthly)\b/.test(q)) {
    const perRoom = source?.priceBasis === 'per_room';
    return reply(`Rent ${source?.priceMax ? 'starts at' : 'is'} ${usd(listing.price)} a month ${perRoom ? 'per bed' : `for this ${listing.listing_type.toLowerCase()}`}`
      + (source?.priceMax ? ` (up to ${usd(source.priceMax)} depending on the unit)` : '')
      + (!perRoom && listing.beds > 1 ? `, about ${usd(listing.price / listing.beds)} per bedroom.` : '.')
      + (has('Utilities included') ? ' Utilities are included.' : ' Utilities aren’t listed as included, so ask the owner.'));
  }
  if (/\b(pets?|dogs?|cats?)\b/.test(q)) return reply(has('Pet friendly') ? 'Yes, the listing says it’s pet friendly. Ask the owner about deposits or size limits.' : 'Pets aren’t listed as allowed. Ask the owner before applying.');
  if (/\b(laundry|washer|dryer)\b/.test(q)) return reply(has('In-unit laundry') ? 'Yes, there’s in-unit laundry.' : 'In-unit laundry isn’t listed. Ask the owner whether there’s shared laundry in the building.');
  if (/\bparking\b/.test(q)) return reply(has('Parking') ? 'Yes, parking is listed.' : 'Parking isn’t listed. Ask the owner about street or permit parking.');
  if (/\bfurnished\b/.test(q)) return reply(has('Furnished') ? 'Yes, it comes furnished. The furniture in the 3D tour shows the layout.' : 'It isn’t listed as furnished. The furniture in the 3D tour is there to show scale.');
  if (/\butilit(y|ies)\b/.test(q)) return reply(has('Utilities included') ? 'Utilities are included in the rent.' : 'Utilities aren’t listed as included, so budget for them separately.');
  if (/\b(available|move[- ]?in|when can i|start date|lease (end|length)|until)\b/.test(q)) {
    const from = new Date(`${listing.available_from}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    const to = listing.available_to ? new Date(`${listing.available_to}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : null;
    return reply(`It’s available from ${from}${to ? ` through ${to}` : ''}.`);
  }
  if (/\b(where|address|location|located|neighbou?rhood)\b/.test(q)) return reply(`It’s at ${listing.address}, ${listing.city}, ${listing.state}, in ${listing.neighborhood || listing.city}.`);
  if (/\bhow many (bed|bath)/.test(q)) {
    const beds = listing.beds < 0 ? 'The bedroom count isn’t listed' : listing.beds === 0 ? 'It’s a studio' : `${listing.beds} bedroom${listing.beds > 1 ? 's' : ''}`;
    return reply(`${beds}${listing.baths > 0 ? ` and ${listing.baths} bathroom${listing.baths > 1 ? 's' : ''}` : ''}.`);
  }
  return null;
}

const normalise = (question: string) => question.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();
const SPATIAL = /\b(big|bigger|biggest|large|larger|largest|small|smaller|smallest|size|sized|dimensions?|measure|long|wide|width|length|tall|height|area|square|sq ?ft|feet|foot|metres?|meters?|fit|fits|space|room for|than|compared?|vs|versus|rooms?|couch|sofa|bed|desk|table|kitchen|bathroom|balcony|furniture)\b/;

/** True when answering needs the 3D tour's measurements (so the UI can open the tour first). */
export function isSpatialQuestion(question: string) {
  return SPATIAL.test(normalise(question));
}

export const isPriceQuestion = (question: string) => /\b(fair|good (deal|price)|overpriced|over ?priced|expensive|cheap|worth|market|reasonable|rip ?off|too much)\b/.test(normalise(question));

export function answerQuestion(question: string, { listing, facts, tourAvailable = true, useSnapshot = true }: AssistantContext): AssistantReply {
  const q = normalise(question);
  const tour = facts && facts.rooms.length ? facts : null;
  const spatial = SPATIAL.test(q);

  if (!tour) {
    const fromListing = listingAnswer(q, listing, useSnapshot);
    if (fromListing) return fromListing;
    if (spatial) {
      return { kind: 'answer', highlight: [], text: !tourAvailable
        ? `This listing doesn’t have a 3D tour yet, so I can’t measure rooms or furniture.${listing.sqft > 0 ? ` It’s listed at ${listing.sqft.toLocaleString('en-US')} sq ft overall.` : ''} Ask ${listing.source?.name ?? 'the owner'} for a floor plan.`
        : facts === null
        ? 'Open the 3D tour and I’ll measure the rooms and furniture for you.'
        : `This place’s 3D tour hasn’t been labelled with rooms and furniture yet, so I can’t measure them. The listing says ${listing.sqft.toLocaleString('en-US')} sq ft overall.` };
    }
    return unknown();
  }

  const rooms = findRooms(q, tour.rooms);
  const objects = findObjects(q, tour.objects, rooms.map(r => r.item));
  const reply = (text: string, highlight: string[]): AssistantReply => ({ text, highlight, kind: 'answer' });

  // will a ___ fit in the ___?
  if (/\b(fit|fits|room for|enough (room|space)|space for|(big|large|wide|long) enough)\b/.test(q)) {
    const item = STANDARD_ITEMS.find(s => s.pattern.test(q));
    if (item) {
      const room = rooms[0]?.item ?? tour.rooms.find(r => item.room.test(r.label));
      if (room) return reply(fitCheck(item, room, tour), [room.id]);
    }
  }

  // superlatives: biggest / smallest room
  const superlative = q.match(/\b(biggest|largest|smallest|tiniest)\b/);
  if (superlative && !objects.length && rooms.length <= 1 && !/\b(than|vs|versus)\b/.test(q)) {
    const smallest = /small|tini/.test(superlative[1]);
    const sorted = [...tour.rooms].sort((a, b) => b.area - a.area);
    const pick = smallest ? sorted[sorted.length - 1] : sorted[0];
    const ranking = `From biggest to smallest: ${sorted.map(r => `${lower(r.label)} ${r.area.toFixed(1)} m²`).join(', ')}.`;
    const asked = rooms[0]?.item;
    if (asked && asked.id !== pick.id) {
      return reply(`No. ${The(pick.label)} is the ${smallest ? 'smallest' : 'biggest'} at ${squareMetres(pick.area)}; ${the(asked.label)} is ${squareMetres(asked.area)}. ${ranking}`, [asked.id, pick.id]);
    }
    return reply(`${asked ? 'Yes. ' : ''}${The(pick.label)} is the ${smallest ? 'smallest' : 'biggest'} at ${squareMetres(pick.area)} (${metres(pick.width)} × ${metres(pick.length)}). ${ranking}`, [pick.id]);
  }

  // comparisons between two things
  const comparing = /\b(bigger|larger|smaller|more space|less space|longer|shorter|wider|than|vs|versus|compared?|comparison|difference|differ|take up|takes up|share|percent(age)?|how much of)\b/.test(q);
  if (comparing) {
    if (rooms.length >= 2 && !objects.length) return reply(compareRooms(rooms[0].item, rooms[1].item, tour), [rooms[0].item.id, rooms[1].item.id]);
    if (objects.length >= 2) return reply(compareObjects(objects[0].item, objects[1].item, tour), [objects[0].item.id, objects[1].item.id]);
    if (objects.length === 1 && rooms.length >= 1) return reply(compareObjectToRoom(objects[0].item, rooms[0].item), [objects[0].item.id, rooms[0].item.id]);
    if (rooms.length === 1) {
      const others = [...tour.rooms].filter(r => r.id !== rooms[0].item.id).sort((a, b) => b.area - a.area);
      if (others.length) return reply(compareRooms(rooms[0].item, others[0], tour) + ' (I compared it with the next-biggest room. Name another room to compare.)', [rooms[0].item.id, others[0].id]);
    }
  }

  // total size
  if (/\b(total|overall|whole (place|apartment|unit)|altogether|in total|square footage)\b/.test(q) && !objects.length) {
    const total = tour.rooms.reduce((sum, r) => sum + r.area, 0);
    return reply(`The rooms in the tour add up to ${squareMetres(total)}. The listing says ${listing.sqft.toLocaleString('en-US')} sq ft; listed square footage usually includes hallways, closets and walls, so it runs higher.`, tour.rooms.map(r => r.id));
  }

  // what rooms / what's in a room
  if (/\bwhat('s| is| are)? (in|inside)\b|\bwhat (furniture|rooms)\b|\blist\b|\bwhich rooms\b|\bhow many rooms\b/.test(q)) {
    if (rooms.length) return reply(rooms.map(r => describeRoom(r.item, tour)).join(' '), rooms.map(r => r.item.id));
    return reply(`The tour has ${tour.rooms.length} rooms: ${tour.rooms.map(r => `${lower(r.label)} (${r.area.toFixed(1)} m²)`).join(', ')}.`, tour.rooms.map(r => r.id));
  }

  // dimensions of a thing
  if (objects.length && (spatial || /\bhow\b/.test(q))) {
    const text = objects.map(o => describeObject(o.item, tour)).join(' ');
    return reply(tour.scale === 'metric' ? text : `${text.replace(/\d+(\.\d+)? m \([^)]*\)/g, '?')} This tour's scale isn't verified, so sizes are relative only.`, objects.map(o => o.item.id));
  }
  if (rooms.length && (spatial || /\bhow\b|\btell me\b|\bwhat\b/.test(q))) {
    return reply(rooms.map(r => describeRoom(r.item, tour)).join(' ') + (tour.scale === 'metric' ? '' : ' This tour’s scale isn’t verified.'), rooms.map(r => r.item.id));
  }

  const fromListing = listingAnswer(q, listing, useSnapshot);
  if (fromListing) return fromListing;
  if (objects.length) return reply(objects.map(o => describeObject(o.item, tour)).join(' '), objects.map(o => o.item.id));
  if (rooms.length) return reply(rooms.map(r => describeRoom(r.item, tour)).join(' '), rooms.map(r => r.item.id));
  return unknown();
}

function unknown(): AssistantReply {
  return {
    kind: 'unknown', highlight: [],
    text: 'I can answer questions about room and furniture sizes (“Is the living room bigger than the bedroom?”, “Will a queen bed fit?”), whether the price is fair, how reliable the listing’s source is, and the listing itself (rent, pets, laundry, move-in date).',
  };
}
