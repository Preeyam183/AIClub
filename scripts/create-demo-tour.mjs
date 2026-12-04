// Generate RentCheck's original, credential-free demo apartments (one GLB per demo listing).
//
// Each apartment is a cut-away "dollhouse": full-height outer walls at the back and left,
// low partitions everywhere else so the whole layout is visible from the default camera.
//
// Naming contract (read by src/lib/sceneFacts.ts and by the assistant):
//   room group    userData {kind: "room", id, label}               one per room
//   mesh "floor"  inside a room group: its footprint is the room's size
//   object group  userData {kind: "object", id, label, category}   one per piece of furniture
// (glTF loaders strip ':' from node names, so the tags live in userData, which loads as glTF extras.)
//   scene userData.rentcheck = {schemaVersion: 2, scale: "metric", units: "m"}
// Real reconstructions can emit the same names once the CV pipeline labels rooms and objects.
import { writeFile } from 'node:fs/promises';
import { BoxGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial, Scene } from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';

globalThis.FileReader = class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend();
  }
};

const WALL_H = 2.6;
const LOW_H = 0.9;
const WALL_T = 0.12;

const palette = {
  wall: 0xe9e2d3, green: 0x829a7e, oak: 0xab7953, darkOak: 0x775a44, upholstery: 0xe0b99b,
  linen: 0xf6eee2, brass: 0xb39053, slate: 0x343b37, clay: 0xb6694b, leaf: 0x526943,
  glass: 0xb7cfd2, tile: 0xdfe3de, steel: 0xb9bcb8, navy: 0x3d4a63, rose: 0xc98f86,
};
const materials = Object.fromEntries(Object.entries(palette).map(([name, color]) =>
  [name, new MeshStandardMaterial({ color, roughness: 0.9 })]));

function mesh(parent, geometry, [x, y, z], color, name) {
  if (color !== 'oak') geometry.deleteAttribute('uv');
  const item = new Mesh(geometry, materials[color]);
  item.position.set(x, y, z);
  if (name) item.name = name;
  parent.add(item);
  return item;
}
const box = (parent, size, position, color, name) => mesh(parent, new BoxGeometry(...size), position, color, name);
const cyl = (parent, size, position, color) => mesh(parent, new CylinderGeometry(...size, 14), position, color);

let objectCount = 0;
function object(room, slug, label, category, [x, z], rotation = 0) {
  const group = new Group();
  objectCount += 1;
  const id = `${room.userData.id}-${slug}`;
  group.name = `object_${id}`;
  group.userData = { kind: 'object', id, label, category };
  group.position.set(x, 0, z);
  group.rotation.y = rotation;
  room.add(group);
  return group;
}

// ---------- furniture (origin = centre of footprint on the floor, front faces +z) ----------
const furniture = {
  sofa(room, slug, [x, z], { width = 2.1, depth = 0.9, rotation = 0, label = 'Couch' } = {}) {
    const g = object(room, slug, label, 'sofa', [x, z], rotation);
    box(g, [width, 0.28, depth], [0, 0.26, 0], 'darkOak');
    box(g, [width, 0.55, 0.22], [0, 0.6, -depth / 2 + 0.11], 'upholstery');
    const seats = Math.max(2, Math.round(width / 0.7));
    const seatW = (width - 0.36) / seats;
    for (let i = 0; i < seats; i += 1) box(g, [seatW - 0.02, 0.15, depth - 0.28], [-width / 2 + 0.18 + seatW * (i + 0.5), 0.47, 0.06], 'linen');
    for (const side of [-1, 1]) box(g, [0.18, 0.5, depth], [side * (width / 2 - 0.09), 0.42, 0], 'upholstery');
    return g;
  },
  armchair(room, slug, [x, z], rotation = 0) {
    const g = object(room, slug, 'Armchair', 'chair', [x, z], rotation);
    box(g, [0.85, 0.25, 0.85], [0, 0.25, 0], 'darkOak');
    box(g, [0.85, 0.5, 0.18], [0, 0.6, -0.33], 'rose');
    box(g, [0.6, 0.14, 0.6], [0, 0.44, 0.06], 'linen');
    for (const side of [-1, 1]) box(g, [0.13, 0.42, 0.85], [side * 0.36, 0.42, 0], 'rose');
    return g;
  },
  coffeeTable(room, slug, [x, z]) {
    const g = object(room, slug, 'Coffee table', 'table', [x, z]);
    cyl(g, [0.5, 0.5, 0.06], [0, 0.42, 0], 'oak');
    cyl(g, [0.1, 0.22, 0.39], [0, 0.2, 0], 'darkOak');
    return g;
  },
  rug(room, slug, [x, z], [w, d]) {
    const g = object(room, slug, 'Rug', 'rug', [x, z]);
    box(g, [w, 0.02, d], [0, 0.011, 0], 'linen');
    for (const side of [-1, 1]) box(g, [0.03, 0.006, d - 0.08], [side * (w / 2 - 0.12), 0.024, 0], 'clay');
    return g;
  },
  tvStand(room, slug, [x, z], rotation = 0) {
    const g = object(room, slug, 'TV stand', 'storage', [x, z], rotation);
    box(g, [1.6, 0.5, 0.42], [0, 0.25, 0], 'darkOak');
    box(g, [1.25, 0.72, 0.05], [0, 0.88, -0.05], 'slate');
    return g;
  },
  bookshelf(room, slug, [x, z], rotation = 0) {
    const g = object(room, slug, 'Bookshelf', 'storage', [x, z], rotation);
    box(g, [0.9, 1.8, 0.32], [0, 0.9, 0], 'oak');
    for (let i = 0; i < 4; i += 1) box(g, [0.8, 0.26, 0.2], [0, 0.32 + i * 0.42, 0.04], ['clay', 'green', 'navy', 'rose'][i]);
    return g;
  },
  plant(room, slug, [x, z]) {
    const g = object(room, slug, 'Plant', 'decor', [x, z]);
    cyl(g, [0.22, 0.16, 0.32], [0, 0.16, 0], 'clay');
    for (let i = 0; i < 7; i += 1) {
      const a = i * (Math.PI * 2 / 7);
      const leaf = box(g, [0.12, 0.5, 0.04], [Math.cos(a) * 0.12, 0.55 + (i % 3) * 0.05, Math.sin(a) * 0.12], 'leaf');
      leaf.rotation.set(0, -a, -0.5);
    }
    return g;
  },
  bed(room, slug, [x, z], size = 'queen', rotation = 0) {
    const sizes = { twin: [0.97, 1.91, 'Twin bed'], full: [1.37, 1.91, 'Full bed'], queen: [1.52, 2.03, 'Queen bed'], king: [1.93, 2.03, 'King bed'] };
    const [w, l, label] = sizes[size];
    const g = object(room, slug, label, 'bed', [x, z], rotation);
    box(g, [w + 0.06, 0.3, l + 0.04], [0, 0.17, 0], 'darkOak');
    box(g, [w, 0.24, l], [0, 0.44, 0], 'linen');
    box(g, [w + 0.06, 0.95, 0.08], [0, 0.6, -l / 2 - 0.02], 'oak');
    box(g, [w - 0.04, 0.06, l * 0.62], [0, 0.58, l * 0.18], size === 'twin' ? 'green' : 'navy');
    const pillows = size === 'twin' ? [0] : [-w / 4, w / 4];
    for (const px of pillows) box(g, [Math.min(0.6, w / 2 - 0.08), 0.12, 0.4], [px, 0.62, -l / 2 + 0.3], 'linen');
    return g;
  },
  nightstand(room, slug, [x, z]) {
    const g = object(room, slug, 'Nightstand', 'storage', [x, z]);
    box(g, [0.5, 0.55, 0.4], [0, 0.275, 0], 'oak');
    cyl(g, [0.06, 0.1, 0.32], [0, 0.71, 0], 'brass');
    return g;
  },
  dresser(room, slug, [x, z], rotation = 0) {
    const g = object(room, slug, 'Dresser', 'storage', [x, z], rotation);
    box(g, [1.2, 0.8, 0.5], [0, 0.4, 0], 'oak');
    for (let i = 0; i < 3; i += 1) box(g, [1.1, 0.02, 0.01], [0, 0.22 + i * 0.22, 0.255], 'darkOak');
    return g;
  },
  desk(room, slug, [x, z], rotation = 0) {
    const g = object(room, slug, 'Desk', 'desk', [x, z], rotation);
    box(g, [1.2, 0.05, 0.6], [0, 0.74, 0], 'oak');
    for (const dx of [-0.55, 0.55]) for (const dz of [-0.25, 0.25]) box(g, [0.05, 0.72, 0.05], [dx, 0.36, dz], 'darkOak');
    const chair = object(room, `${slug}-chair`, 'Desk chair', 'chair', [x, z], rotation);
    box(chair, [0.46, 0.08, 0.46], [0, 0.46, 0.55], 'green');
    box(chair, [0.46, 0.46, 0.06], [0, 0.72, 0.76], 'green');
    return g;
  },
  wardrobe(room, slug, [x, z], rotation = 0) {
    const g = object(room, slug, 'Wardrobe', 'storage', [x, z], rotation);
    box(g, [1.0, 2.0, 0.6], [0, 1.0, 0], 'wall');
    box(g, [0.02, 1.9, 0.01], [0, 1.0, 0.305], 'darkOak');
    return g;
  },
  counter(room, slug, [x, z], length, rotation = 0) {
    const g = object(room, slug, 'Kitchen counter', 'counter', [x, z], rotation);
    box(g, [length, 0.86, 0.62], [0, 0.43, 0], 'wall');
    box(g, [length + 0.02, 0.04, 0.64], [0, 0.88, 0], 'slate');
    cyl(g, [0.2, 0.2, 0.01], [length / 2 - 0.5, 0.905, 0], 'steel');
    box(g, [length, 0.7, 0.35], [0, 1.85, -0.13], 'wall');
    return g;
  },
  fridge(room, slug, [x, z], rotation = 0) {
    const g = object(room, slug, 'Fridge', 'appliance', [x, z], rotation);
    box(g, [0.76, 1.8, 0.72], [0, 0.9, 0], 'steel');
    box(g, [0.03, 0.5, 0.03], [0.3, 1.25, 0.37], 'slate');
    return g;
  },
  stove(room, slug, [x, z], rotation = 0) {
    const g = object(room, slug, 'Stove', 'appliance', [x, z], rotation);
    box(g, [0.76, 0.9, 0.65], [0, 0.45, 0], 'slate');
    for (const dx of [-0.18, 0.18]) for (const dz of [-0.15, 0.15]) cyl(g, [0.09, 0.09, 0.01], [dx, 0.905, dz], 'steel');
    return g;
  },
  diningTable(room, slug, [x, z], seats = 4) {
    const w = seats > 4 ? 1.8 : 1.2;
    const g = object(room, slug, 'Dining table', 'table', [x, z]);
    box(g, [w, 0.05, 0.85], [0, 0.75, 0], 'oak');
    for (const dx of [-w / 2 + 0.06, w / 2 - 0.06]) for (const dz of [-0.36, 0.36]) box(g, [0.06, 0.73, 0.06], [dx, 0.365, dz], 'darkOak');
    const chairs = object(room, `${slug}-chairs`, `Dining chairs (${seats})`, 'chair', [x, z]);
    const per = seats / 2;
    for (let i = 0; i < per; i += 1) {
      const cx = -w / 2 + (w / per) * (i + 0.5);
      for (const side of [-1, 1]) {
        box(chairs, [0.42, 0.06, 0.42], [cx, 0.46, side * 0.65], 'upholstery');
        box(chairs, [0.42, 0.45, 0.05], [cx, 0.7, side * 0.84], 'upholstery');
      }
    }
    return g;
  },
  bathtub(room, slug, [x, z], rotation = 0) {
    const g = object(room, slug, 'Bathtub', 'fixture', [x, z], rotation);
    box(g, [1.52, 0.55, 0.76], [0, 0.275, 0], 'linen');
    box(g, [1.36, 0.05, 0.6], [0, 0.53, 0], 'glass');
    return g;
  },
  toilet(room, slug, [x, z], rotation = 0) {
    const g = object(room, slug, 'Toilet', 'fixture', [x, z], rotation);
    cyl(g, [0.2, 0.17, 0.4], [0, 0.2, 0.06], 'linen');
    box(g, [0.42, 0.38, 0.18], [0, 0.6, -0.2], 'linen');
    return g;
  },
  vanity(room, slug, [x, z], rotation = 0) {
    const g = object(room, slug, 'Bathroom vanity', 'fixture', [x, z], rotation);
    box(g, [0.8, 0.82, 0.5], [0, 0.41, 0], 'oak');
    cyl(g, [0.17, 0.17, 0.02], [0, 0.84, 0.02], 'linen');
    box(g, [0.6, 0.75, 0.03], [0, 1.45, -0.24], 'glass');
    return g;
  },
  railing(room, slug, [x, z], length) {
    const g = object(room, slug, 'Balcony railing', 'railing', [x, z]);
    box(g, [length, 0.05, 0.05], [0, 1.0, 0], 'slate');
    for (let i = 0; i <= Math.round(length / 0.25); i += 1) box(g, [0.025, 1.0, 0.025], [-length / 2 + i * 0.25, 0.5, 0], 'slate');
    return g;
  },
  bistroSet(room, slug, [x, z]) {
    const g = object(room, slug, 'Bistro table', 'table', [x, z]);
    cyl(g, [0.3, 0.3, 0.03], [0, 0.72, 0], 'brass');
    cyl(g, [0.03, 0.03, 0.7], [0, 0.36, 0], 'slate');
    for (const dx of [-0.48, 0.48]) box(g, [0.38, 0.04, 0.38], [dx, 0.45, 0], 'green');
    return g;
  },
};

// ---------- rooms and walls ----------
function addRoom(scene, { slug, label, x, z, w, d, floor = 'oak' }) {
  const room = new Group();
  room.name = `room_${slug}`;
  room.userData = { kind: 'room', id: slug, label };
  room.position.set(x + w / 2, 0, z + d / 2); // room origin at its centre
  scene.add(room);
  if (floor === 'oak') {
    const planks = Math.max(4, Math.round(d / 0.37));
    const floorBase = box(room, [w, 0.04, d], [0, -0.02, 0], 'darkOak', 'floor');
    floorBase.userData = { label: `${label} floor` };
    for (let i = 0; i < planks; i += 1) box(room, [w - 0.02, 0.012, d / planks - 0.012], [0, 0.006, -d / 2 + (d / planks) * (i + 0.5)], 'oak');
  } else {
    box(room, [w, 0.04, d], [0, -0.02, 0], floor, 'floor').userData = { label: `${label} floor` };
  }
  return room;
}

function wall(scene, [x1, z1], [x2, z2], height, color = 'wall', door) {
  // axis-aligned wall segment, optional doorway {at, width} measured from the first point
  const horizontal = z1 === z2;
  const length = horizontal ? Math.abs(x2 - x1) : Math.abs(z2 - z1);
  const pieces = door ? [[0, door.at - door.width / 2], [door.at + door.width / 2, length]] : [[0, length]];
  for (const [a, b] of pieces) {
    if (b - a < 0.05) continue;
    const mid = (a + b) / 2;
    const size = horizontal ? [b - a, height, WALL_T] : [WALL_T, height, b - a];
    const pos = horizontal ? [Math.min(x1, x2) + mid, height / 2, z1] : [x1, height / 2, Math.min(z1, z2) + mid];
    box(scene, size, pos, color);
  }
}

function buildApartment({ id, rooms, furnish }) {
  objectCount = 0;
  const scene = new Scene();
  scene.name = `apartment:${id}`;
  scene.userData = { rentcheck: { schemaVersion: 2, scale: 'metric', units: 'm', apartment: id } };
  const byId = {};
  for (const spec of rooms) byId[spec.slug] = addRoom(scene, spec);

  const minX = Math.min(...rooms.map(r => r.x));
  const maxX = Math.max(...rooms.map(r => r.x + r.w));
  const minZ = Math.min(...rooms.map(r => r.z));
  for (const r of rooms) {
    // back wall full height if the room touches the back of the plan, otherwise a low partition
    wall(scene, [r.x, r.z], [r.x + r.w, r.z], r.z === minZ ? WALL_H : LOW_H, r.z === minZ ? 'green' : 'wall', r.z === minZ ? null : { at: r.w / 2, width: 0.9 });
    // left wall: full height on the outer edge, low partition with a doorway between rooms
    wall(scene, [r.x, r.z], [r.x, r.z + r.d], r.x === minX ? WALL_H : LOW_H, 'wall', r.x === minX ? null : { at: r.d / 2, width: 0.9 });
    if (r.x + r.w === maxX) wall(scene, [maxX, r.z], [maxX, r.z + r.d], LOW_H, 'wall');
  }
  for (const r of rooms) {
    const front = r.z + r.d;
    const coveredBehind = rooms.some(o => o !== r && o.z === front);
    if (!coveredBehind) wall(scene, [r.x, front], [r.x + r.w, front], 0.18, 'wall'); // skirting on the open side
  }
  furnish(byId);
  return scene;
}

// ---------- the six demo apartments (sizes in metres) ----------
const apartments = [
  {
    id: 'maple-loft', // 1 bed, 1 bath
    rooms: [
      { slug: 'living-room', label: 'Living room', x: 0, z: 0, w: 5.2, d: 4.4 },
      { slug: 'kitchen', label: 'Kitchen', x: 5.2, z: 0, w: 3.2, d: 4.4, floor: 'tile' },
      { slug: 'bedroom', label: 'Bedroom', x: 0, z: 4.4, w: 4.0, d: 3.6 },
      { slug: 'bathroom', label: 'Bathroom', x: 4.0, z: 4.4, w: 2.6, d: 2.0, floor: 'tile' },
    ],
    furnish: r => {
      const L = r['living-room'];
      furniture.rug(L, 'rug', [0.1, 0.2], [2.9, 1.9]);
      furniture.sofa(L, 'couch', [0, -1.55], { width: 2.35, depth: 0.95 });
      furniture.coffeeTable(L, 'coffee-table', [0, 0.1]);
      furniture.armchair(L, 'armchair', [1.8, 0.1], -Math.PI / 2);
      furniture.tvStand(L, 'tv-stand', [0, 1.9], Math.PI);
      furniture.bookshelf(L, 'bookshelf', [-2.35, 0.6], Math.PI / 2);
      furniture.plant(L, 'plant', [2.2, -1.7]);
      const K = r.kitchen;
      furniture.counter(K, 'counter', [-0.2, -1.88], 2.6);
      furniture.fridge(K, 'fridge', [1.15, -1.8]);
      furniture.diningTable(K, 'dining-table', [0, 0.7], 4);
      const B = r.bedroom;
      furniture.bed(B, 'bed', [-0.7, -0.6], 'queen');
      furniture.nightstand(B, 'nightstand', [0.35, -1.5]);
      furniture.dresser(B, 'dresser', [1.3, 1.45], Math.PI);
      furniture.wardrobe(B, 'wardrobe', [1.65, -1.0], -Math.PI / 2);
      const T = r.bathroom;
      furniture.bathtub(T, 'bathtub', [0.45, -0.58]);
      furniture.toilet(T, 'toilet', [-0.9, 0.5], Math.PI / 2);
      furniture.vanity(T, 'vanity', [0.7, 0.72], Math.PI);
    },
  },
  {
    id: 'college-avenue', // furnished 1 bed sublease
    rooms: [
      { slug: 'living-room', label: 'Living room', x: 0, z: 0, w: 4.2, d: 3.8 },
      { slug: 'kitchen', label: 'Kitchenette', x: 4.2, z: 0, w: 2.6, d: 3.8, floor: 'tile' },
      { slug: 'bedroom', label: 'Bedroom', x: 0, z: 3.8, w: 3.4, d: 3.2 },
      { slug: 'bathroom', label: 'Bathroom', x: 3.4, z: 3.8, w: 2.2, d: 1.7, floor: 'tile' },
    ],
    furnish: r => {
      const L = r['living-room'];
      furniture.sofa(L, 'couch', [0, -1.35], { width: 1.9, depth: 0.88 });
      furniture.coffeeTable(L, 'coffee-table', [0, 0.1]);
      furniture.tvStand(L, 'tv-stand', [0, 1.6], Math.PI);
      furniture.plant(L, 'plant', [1.8, -1.5]);
      const K = r.kitchen;
      furniture.counter(K, 'counter', [-0.1, -1.58], 2.2);
      furniture.fridge(K, 'fridge', [0.85, 1.4], Math.PI);
      furniture.bistroSet(K, 'bistro-table', [-0.2, 0.4]);
      const B = r.bedroom;
      furniture.bed(B, 'bed', [-0.8, -0.5], 'full');
      furniture.desk(B, 'desk', [0.9, -1.25]);
      furniture.wardrobe(B, 'wardrobe', [1.35, 0.9], -Math.PI / 2);
      const T = r.bathroom;
      furniture.bathtub(T, 'bathtub', [0.3, -0.45]);
      furniture.toilet(T, 'toilet', [-0.75, 0.45], Math.PI / 2);
    },
  },
  {
    id: 'river-house', // 2 bed, 2 bath, balcony
    rooms: [
      { slug: 'living-room', label: 'Living room', x: 0, z: 0, w: 5.6, d: 4.6 },
      { slug: 'kitchen', label: 'Kitchen & dining', x: 5.6, z: 0, w: 4.0, d: 4.6, floor: 'tile' },
      { slug: 'primary-bedroom', label: 'Primary bedroom', x: 0, z: 4.6, w: 4.4, d: 3.8 },
      { slug: 'second-bedroom', label: 'Second bedroom', x: 4.4, z: 4.6, w: 3.6, d: 3.2 },
      { slug: 'bathroom', label: 'Bathroom', x: 8.0, z: 4.6, w: 2.4, d: 2.0, floor: 'tile' },
      { slug: 'balcony', label: 'Balcony', x: 9.6, z: 0, w: 1.8, d: 3.0, floor: 'tile' },
    ],
    furnish: r => {
      const L = r['living-room'];
      furniture.rug(L, 'rug', [0, 0], [3.2, 2.2]);
      furniture.sofa(L, 'couch', [-0.3, -1.75], { width: 2.6, depth: 1.0 });
      furniture.armchair(L, 'armchair', [2.1, 0], -Math.PI / 2);
      furniture.coffeeTable(L, 'coffee-table', [-0.3, 0]);
      furniture.tvStand(L, 'tv-stand', [-0.3, 2.05], Math.PI);
      furniture.bookshelf(L, 'bookshelf', [-2.55, 0.5], Math.PI / 2);
      const K = r.kitchen;
      furniture.counter(K, 'counter', [-0.4, -1.98], 3.0);
      furniture.fridge(K, 'fridge', [1.55, -1.9]);
      furniture.stove(K, 'stove', [-1.55, 1.85], Math.PI);
      furniture.diningTable(K, 'dining-table', [0, 0.6], 6);
      const P = r['primary-bedroom'];
      furniture.bed(P, 'bed', [-0.6, -0.7], 'queen');
      furniture.nightstand(P, 'nightstand', [0.5, -1.65]);
      furniture.dresser(P, 'dresser', [1.4, 1.65], Math.PI);
      const S = r['second-bedroom'];
      furniture.bed(S, 'bed', [-0.85, -0.55], 'full');
      furniture.desk(S, 'desk', [0.95, -1.25]);
      const T = r.bathroom;
      furniture.bathtub(T, 'bathtub', [0.35, -0.58]);
      furniture.vanity(T, 'vanity', [-0.6, 0.72], Math.PI);
      const Y = r.balcony;
      furniture.bistroSet(Y, 'bistro-table', [0, -0.2]);
      furniture.plant(Y, 'plant', [0.5, 1.1]);
    },
  },
  {
    id: 'george-studio', // studio
    rooms: [
      { slug: 'main-room', label: 'Main room', x: 0, z: 0, w: 6.0, d: 4.6 },
      { slug: 'kitchen', label: 'Kitchen', x: 6.0, z: 0, w: 2.6, d: 2.4, floor: 'tile' },
      { slug: 'bathroom', label: 'Bathroom', x: 6.0, z: 2.4, w: 2.6, d: 2.2, floor: 'tile' },
    ],
    furnish: r => {
      const M = r['main-room'];
      furniture.bed(M, 'bed', [-1.95, -1.25], 'full');
      furniture.nightstand(M, 'nightstand', [-0.95, -2.0]);
      furniture.sofa(M, 'couch', [1.4, 1.75], { width: 1.6, depth: 0.85, rotation: Math.PI, label: 'Loveseat' });
      furniture.coffeeTable(M, 'coffee-table', [1.4, 0.75]);
      furniture.desk(M, 'desk', [1.7, -1.9]);
      furniture.plant(M, 'plant', [2.7, -0.3]);
      const K = r.kitchen;
      furniture.counter(K, 'counter', [-0.2, -0.88], 2.0);
      furniture.fridge(K, 'fridge', [0.85, 0.55], Math.PI);
      const T = r.bathroom;
      furniture.bathtub(T, 'bathtub', [0.4, 0.6]);
      furniture.toilet(T, 'toilet', [-0.95, -0.5], Math.PI / 2);
      furniture.vanity(T, 'vanity', [0.5, -0.82]);
    },
  },
  {
    id: 'garden-flat', // furnished 1 bed sublease
    rooms: [
      { slug: 'living-room', label: 'Living room', x: 0, z: 0, w: 4.8, d: 4.2 },
      { slug: 'kitchen', label: 'Kitchen', x: 4.8, z: 0, w: 3.0, d: 4.2, floor: 'tile' },
      { slug: 'bedroom', label: 'Bedroom', x: 0, z: 4.2, w: 3.8, d: 3.4 },
      { slug: 'bathroom', label: 'Bathroom', x: 3.8, z: 4.2, w: 2.4, d: 1.9, floor: 'tile' },
    ],
    furnish: r => {
      const L = r['living-room'];
      furniture.rug(L, 'rug', [0, 0.1], [2.6, 1.8]);
      furniture.sofa(L, 'couch', [0, -1.5], { width: 2.2, depth: 0.92 });
      furniture.coffeeTable(L, 'coffee-table', [0, 0.1]);
      furniture.armchair(L, 'armchair', [-1.8, 0.2], Math.PI / 2);
      furniture.plant(L, 'plant', [2.0, -1.6]);
      const K = r.kitchen;
      furniture.counter(K, 'counter', [-0.2, -1.78], 2.4);
      furniture.fridge(K, 'fridge', [1.05, -1.7]);
      furniture.diningTable(K, 'dining-table', [0, 0.8], 4);
      const B = r.bedroom;
      furniture.bed(B, 'bed', [-0.6, -0.55], 'queen');
      furniture.nightstand(B, 'nightstand', [0.45, -1.4]);
      furniture.dresser(B, 'dresser', [1.2, 1.4], Math.PI);
      const T = r.bathroom;
      furniture.bathtub(T, 'bathtub', [0.35, -0.53]);
      furniture.toilet(T, 'toilet', [-0.85, 0.45], Math.PI / 2);
    },
  },
  {
    id: 'park-apartment', // 3 bed, 2 bath
    rooms: [
      { slug: 'living-room', label: 'Living room', x: 0, z: 0, w: 6.0, d: 5.0 },
      { slug: 'kitchen', label: 'Kitchen & dining', x: 6.0, z: 0, w: 4.4, d: 5.0, floor: 'tile' },
      { slug: 'primary-bedroom', label: 'Primary bedroom', x: 0, z: 5.0, w: 4.4, d: 4.0 },
      { slug: 'second-bedroom', label: 'Second bedroom', x: 4.4, z: 5.0, w: 3.6, d: 3.4 },
      { slug: 'third-bedroom', label: 'Third bedroom', x: 8.0, z: 5.0, w: 3.4, d: 3.2 },
      { slug: 'bathroom', label: 'Bathroom', x: 10.4, z: 0, w: 2.4, d: 2.2, floor: 'tile' },
    ],
    furnish: r => {
      const L = r['living-room'];
      furniture.rug(L, 'rug', [0, 0.1], [3.4, 2.4]);
      furniture.sofa(L, 'couch', [-0.2, -1.95], { width: 2.8, depth: 1.0, label: 'Sectional couch' });
      furniture.armchair(L, 'armchair', [2.3, 0.1], -Math.PI / 2);
      furniture.coffeeTable(L, 'coffee-table', [-0.2, 0.1]);
      furniture.tvStand(L, 'tv-stand', [-0.2, 2.25], Math.PI);
      furniture.bookshelf(L, 'bookshelf', [-2.75, 0.6], Math.PI / 2);
      furniture.plant(L, 'plant', [2.5, -2.0]);
      const K = r.kitchen;
      furniture.counter(K, 'counter', [-0.4, -2.18], 3.4);
      furniture.fridge(K, 'fridge', [1.75, -2.1]);
      furniture.stove(K, 'stove', [-1.7, 2.1], Math.PI);
      furniture.diningTable(K, 'dining-table', [0, 0.6], 6);
      const P = r['primary-bedroom'];
      furniture.bed(P, 'bed', [-0.6, -0.8], 'queen');
      furniture.nightstand(P, 'nightstand', [0.5, -1.75]);
      furniture.dresser(P, 'dresser', [1.4, 1.75], Math.PI);
      furniture.wardrobe(P, 'wardrobe', [1.85, -0.8], -Math.PI / 2);
      const S = r['second-bedroom'];
      furniture.bed(S, 'bed', [-0.85, -0.6], 'full');
      furniture.dresser(S, 'dresser', [0.9, 1.45], Math.PI);
      const H = r['third-bedroom'];
      furniture.bed(H, 'bed', [-1.1, -0.5], 'twin');
      furniture.desk(H, 'desk', [0.8, -1.25]);
      const T = r.bathroom;
      furniture.bathtub(T, 'bathtub', [0.35, -0.68]);
      furniture.toilet(T, 'toilet', [-0.85, 0.55], Math.PI / 2);
      furniture.vanity(T, 'vanity', [0.6, 0.82], Math.PI);
    },
  },
];

// A small procedural wood-grain PNG, embedded to exercise textured GLB playback.
const woodGrain = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAnklEQVR4nO2SNw6DQBQF//2P50TOaYElg9txiyyBVlQuXL9mRvPkvQ4MnUKVCUnk4tp3pqGhURlZ4uO7T5ZJo5uCIgsJfYtt6el1RVXEyNkYhw6OdWPsa+oqJY09POfBPLa0dU6eBsjZGHgv1rmja0vKPCIKbL6J5Ww00RFT1yMdMXU90hFT1yMduZJuTyxX0u2J5Uq6PbH8n/gDT/wA8nms8A8Keh4AAAAASUVORK5CYII=',
  'base64',
);

for (const apartment of apartments) {
  const scene = buildApartment(apartment);
  const exporter = new GLTFExporter();
  exporter.register(writer => ({
    async writeMaterialAsync(material, definition) {
      if (material !== materials.oak) return;
      const bufferView = await writer.processBufferViewImage(new Blob([woodGrain], { type: 'image/png' }));
      writer.json.images = [{ bufferView, mimeType: 'image/png' }];
      writer.json.textures = [{ source: 0 }];
      definition.pbrMetallicRoughness.baseColorTexture = { index: 0 };
    },
  }));
  const bytes = await exporter.parseAsync(scene, { binary: true });
  await writeFile(new URL(`../public/tours/${apartment.id}.glb`, import.meta.url), Buffer.from(bytes));
  console.log(`public/tours/${apartment.id}.glb  ${(bytes.byteLength / 1024).toFixed(0)} KB  ${apartment.rooms.length} rooms, ${objectCount} objects`);
}
