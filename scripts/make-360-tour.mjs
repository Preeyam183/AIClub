#!/usr/bin/env node
// Builds public/tours/360/<listing-id>/tour.json from the 360° photos in that folder.
//
//   1. Put one equirectangular photo (2:1, e.g. 6000×3000) per room in public/tours/360/<listing-id>/
//      Name them in walking order: 01-living-room.jpg, 02-kitchen.jpg, 03-bedroom.jpg ...
//   2. node scripts/make-360-tour.mjs <listing-id> "Title" [--size living-room=5.2x4.4 ...]
//   3. Open the listing with ?pano-debug, hover a doorway and read its u value, then edit the
//      "u" of that link in tour.json so the arrow sits on the doorway.
import { readdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [id, title = id, ...rest] = process.argv.slice(2);
if (!id) { console.error('Usage: node scripts/make-360-tour.mjs <listing-id> "Title" [--size room=WxL]'); process.exit(1); }
const dir = join('public', 'tours', '360', id);
if (!existsSync(dir)) { console.error(`Make the folder ${dir} and put the photos in it first.`); process.exit(1); }
const sizes = Object.fromEntries(rest.filter(arg => arg.includes('=')).map(arg => {
  const [room, size] = arg.replace(/^--size\s*/, '').split('=');
  const [width, length] = size.split('x').map(Number);
  return [room, { width, length }];
}));
const photos = readdirSync(dir).filter(name => /\.(jpe?g|png|webp)$/i.test(name)).sort();
if (!photos.length) { console.error(`No photos found in ${dir}.`); process.exit(1); }
const slug = name => name.replace(/\.[^.]+$/, '').replace(/^\d+[-_ ]*/, '').toLowerCase();
const label = name => { const text = slug(name).replace(/[-_]+/g, ' '); return text.charAt(0).toUpperCase() + text.slice(1); };
const previous = existsSync(join(dir, 'tour.json')) ? JSON.parse(readFileSync(join(dir, 'tour.json'), 'utf8')) : null;
const rooms = photos.map((name, index) => {
  const roomId = slug(name);
  const kept = previous?.rooms?.find(room => room.id === roomId);
  const links = [];
  if (index > 0) links.push({ to: slug(photos[index - 1]), u: 0.25 });
  if (index < photos.length - 1) links.push({ to: slug(photos[index + 1]), u: 0.5 });
  return { id: roomId, label: kept?.label ?? label(name), image: name, ...(sizes[roomId] ?? (kept?.width ? { width: kept.width, length: kept.length } : {})), startU: kept?.startU ?? 0.5, links: kept?.links ?? links };
});
writeFileSync(join(dir, 'tour.json'), JSON.stringify({ id, title, source: 'Photographed on site', rooms }, null, 1));
console.log(`Wrote ${join(dir, 'tour.json')} with ${rooms.length} rooms: ${rooms.map(room => room.label).join(', ')}`);
