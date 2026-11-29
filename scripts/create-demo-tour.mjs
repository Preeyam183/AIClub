// Generate RentCheck's original, credential-free demo room.
import { writeFile } from 'node:fs/promises';
import { BoxGeometry, CylinderGeometry, Mesh, MeshStandardMaterial, Scene } from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';

globalThis.FileReader = class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend();
  }
};

const room = new Scene();
const palette = {
  wall: 0xe9e2d3, green: 0x829a7e, oak: 0xab7953, darkOak: 0x775a44,
  upholstery: 0xe0b99b, linen: 0xf6eee2, brass: 0xb39053, slate: 0x343b37,
  clay: 0xb6694b, leaf: 0x526943, glass: 0xb7cfd2,
};
const materials = Object.fromEntries(Object.entries(palette).map(([name, color]) =>
  [name, new MeshStandardMaterial({ color, roughness: 0.9 })]));

function place(geometry, [x, y, z], color) {
  if (color !== 'oak') geometry.deleteAttribute('uv');
  const mesh = new Mesh(geometry, materials[color]);
  mesh.position.set(x, y, z);
  room.add(mesh);
  return mesh;
}

function box(size, position, color) {
  return place(new BoxGeometry(...size), position, color);
}

function cylinder(size, position, color) {
  return place(new CylinderGeometry(...size, 12), position, color);
}

box([6, 0.18, 4.4], [0, -0.14, 0], 'darkOak');
for (let row = 0; row < 12; row += 1) {
  const z = -2.02 + row * 0.367;
  const split = row % 2 ? -0.9 : 0.65;
  box([split + 2.99, 0.055, 0.358], [(split - 3) / 2, -0.02, z], 'oak');
  box([2.99 - split, 0.055, 0.358], [(split + 3) / 2, -0.02, z], 'oak');
}
box([6, 2.65, 0.14], [0, 1.33, -2.2], 'green');
box([0.14, 2.65, 4.4], [-3, 1.33, 0], 'wall');
box([5.91, 0.1, 0.08], [0, 0.055, -2.1], 'linen');
box([0.08, 0.1, 4.25], [-2.9, 0.055, 0], 'linen');

box([2.35, 0.29, 0.98], [-0.63, 0.28, -1.51], 'darkOak');
box([2.35, 0.95, 0.24], [-0.63, 0.61, -1.93], 'upholstery');
for (const x of [-1.33, -0.63, 0.07]) {
  box([0.67, 0.17, 0.7], [x, 0.49, -1.45], 'linen');
  box([0.67, 0.4, 0.2], [x, 0.75, -1.73], 'upholstery');
}
for (const x of [-1.75, 0.49]) box([0.18, 0.54, 0.94], [x, 0.47, -1.48], 'upholstery');

box([2.9, 0.023, 1.92], [-0.55, 0.025, 0.45], 'linen');
for (const x of [-1.91, 0.81]) box([0.035, 0.006, 1.85], [x, 0.039, 0.45], 'clay');
cylinder([0.7, 0.7, 0.09], [-0.55, 0.43, 0.29], 'oak');
cylinder([0.15, 0.3, 0.39], [-0.55, 0.195, 0.29], 'darkOak');
box([0.24, 0.045, 0.34], [-0.35, 0.49, 0.32], 'green').rotation.y = 0.19;
cylinder([0.09, 0.08, 0.16], [-0.78, 0.55, 0.13], 'clay');

box([1.35, 0.1, 0.64], [1.9, 0.77, -1.75], 'oak');
for (const x of [1.31, 2.49]) {
  for (const z of [-1.98, -1.52]) box([0.08, 0.74, 0.08], [x, 0.37, z], 'darkOak');
}
box([0.5, 0.12, 0.55], [1.91, 0.46, -0.9], 'green');
box([0.51, 0.52, 0.08], [1.91, 0.65, -0.64], 'green');
for (const x of [1.73, 2.09]) {
  for (const z of [-1.08, -0.72]) box([0.065, 0.46, 0.065], [x, 0.23, z], 'darkOak');
}
cylinder([0.13, 0.13, 0.035], [2.28, 0.84, -1.83], 'brass');
cylinder([0.022, 0.022, 0.33], [2.28, 1, -1.83], 'brass');
cylinder([0.08, 0.21, 0.2], [2.28, 1.21, -1.83], 'linen');

box([1.02, 1.04, 0.05], [1.87, 1.87, -2.11], 'linen');
box([0.86, 0.88, 0.025], [1.87, 1.87, -2.07], 'glass');
box([0.025, 0.89, 0.03], [1.87, 1.87, -2.045], 'linen');
box([0.88, 0.025, 0.03], [1.87, 1.87, -2.045], 'linen');
for (const [index, color] of ['upholstery', 'linen', 'clay'].entries()) {
  const x = -1.42 + index * 0.67;
  box([0.53, 0.65, 0.045], [x, 1.83, -2.1], 'darkOak');
  box([0.47, 0.59, 0.025], [x, 1.83, -2.068], color);
  box([0.17, 0.26, 0.012], [x, 1.83, -2.05], 'green').rotation.z = 0.3 - index * 0.2;
}

cylinder([0.25, 0.17, 0.34], [2.28, 0.17, 1.12], 'clay');
for (let index = 0; index < 8; index += 1) {
  const direction = index * (Math.PI / 4);
  const leaf = box([0.13, 0.49, 0.04],
    [2.28 + Math.cos(direction) * 0.14, 0.52 + index * 0.033, 1.12 + Math.sin(direction) * 0.14], 'leaf');
  leaf.rotation.set(0, -direction, -0.52);
}

// A small procedural wood-grain PNG, embedded to exercise textured GLB playback.
const woodGrain = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAnklEQVR4nO2SNw6DQBQF//2P50TOaYElg9txiyyBVlQuXL9mRvPkvQ4MnUKVCUnk4tp3pqGhURlZ4uO7T5ZJo5uCIgsJfYtt6el1RVXEyNkYhw6OdWPsa+oqJY09POfBPLa0dU6eBsjZGHgv1rmja0vKPCIKbL6J5Ww00RFT1yMdMXU90hFT1yMduZJuTyxX0u2J5Uq6PbH8n/gDT/wA8nms8A8Keh4AAAAASUVORK5CYII=',
  'base64',
);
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
const bytes = await exporter.parseAsync(room, { binary: true });
await writeFile(new URL('../public/tours/maple-loft.glb', import.meta.url), Buffer.from(bytes));
