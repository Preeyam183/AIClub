import { Box3, Matrix4, Quaternion, Vector3 } from 'three';
import type { Object3D } from 'three';

/**
 * Measurable facts about a 3D tour: rooms (from their floor footprint) and labelled
 * furniture (from its bounding box). The assistant answers spatial questions from these.
 *
 * Tagging contract in the GLB (see scripts/create-demo-tour.mjs), stored as glTF extras:
 *   room    userData {kind: "room", id, label}, containing a mesh named "floor"
 *   object  userData {kind: "object", id, label, category}
 *   scene userData.rentcheck.scale: "metric" when 1 unit = 1 metre, otherwise "unverified"
 */
export type RoomFact = {
  id: string; label: string;
  width: number; length: number; area: number;
  center: [number, number, number];
};
export type ObjectFact = {
  id: string; label: string; category: string; roomId: string | null;
  width: number; depth: number; height: number;
  center: [number, number, number];
};
export type SceneFacts = { scale: 'metric' | 'unverified'; rooms: RoomFact[]; objects: ObjectFact[] };

export const emptyFacts: SceneFacts = { scale: 'unverified', rooms: [], objects: [] };

const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;

/** Size of an object's geometry in its own (unrotated) frame, so a rotated couch keeps width ≥ depth. */
function localSize(node: Object3D, rootInverse: Matrix4) {
  const unrotate = new Matrix4().copy(node.matrixWorld).invert();
  const box = new Box3();
  const point = new Vector3();
  node.traverse(child => {
    const geometry = (child as { geometry?: { attributes?: { position?: { count: number; getX(i: number): number; getY(i: number): number; getZ(i: number): number } } } }).geometry;
    const position = geometry?.attributes?.position;
    if (!position) return;
    const toLocal = new Matrix4().multiplyMatrices(unrotate, child.matrixWorld);
    for (let i = 0; i < position.count; i += 1) {
      box.expandByPoint(point.set(position.getX(i), position.getY(i), position.getZ(i)).applyMatrix4(toLocal));
    }
  });
  const world = new Box3().setFromObject(node);
  world.applyMatrix4(rootInverse);
  const center = world.getCenter(new Vector3());
  // Convert from the node's own units back to the tour's units if anything in between is scaled.
  const relative = new Matrix4().multiplyMatrices(rootInverse, node.matrixWorld);
  const scale = new Vector3();
  relative.decompose(new Vector3(), new Quaternion(), scale);
  const size = box.getSize(new Vector3()).multiply(scale);
  return { size, center };
}

/** Read room and furniture measurements from a loaded tour, before the viewer rescales it. */
export function extractSceneFacts(root: Object3D): SceneFacts {
  root.updateMatrixWorld(true);
  const rootInverse = new Matrix4().copy(root.matrixWorld).invert();
  const meta = (root.userData?.rentcheck ?? {}) as { scale?: string };
  const rooms: RoomFact[] = [];
  const objects: ObjectFact[] = [];
  const roomBoxes: { id: string; box: Box3 }[] = [];

  root.traverse(node => {
    if (node.userData?.kind !== 'room') return;
    const floor = node.getObjectByName('floor') ?? node;
    const box = new Box3().setFromObject(floor).applyMatrix4(rootInverse);
    const size = box.getSize(new Vector3());
    const center = box.getCenter(new Vector3());
    const id = String(node.userData.id || node.name);
    rooms.push({
      id, label: String(node.userData.label || id.replace(/[-_]/g, ' ')),
      width: round(Math.max(size.x, size.z)), length: round(Math.min(size.x, size.z)),
      area: round(size.x * size.z, 1), center: [round(center.x), 0, round(center.z)],
    });
    roomBoxes.push({ id, box });
  });

  root.traverse(node => {
    if (node.userData?.kind !== 'object') return;
    const { size, center } = localSize(node, rootInverse);
    let roomId: string | null = null;
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (parent.userData?.kind === 'room') { roomId = String(parent.userData.id || parent.name); break; }
    }
    if (!roomId) roomId = roomBoxes.find(r => center.x >= r.box.min.x && center.x <= r.box.max.x && center.z >= r.box.min.z && center.z <= r.box.max.z)?.id ?? null;
    const id = String(node.userData.id || node.name);
    objects.push({
      id,
      label: String(node.userData.label || id.replace(/[-_]/g, ' ')),
      category: String(node.userData?.category || 'object'),
      roomId,
      width: round(Math.max(size.x, size.z)), depth: round(Math.min(size.x, size.z)), height: round(size.y),
      center: [round(center.x), round(center.y), round(center.z)],
    });
  });

  return { scale: meta.scale === 'metric' ? 'metric' : 'unverified', rooms, objects };
}
