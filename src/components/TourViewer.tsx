import { useEffect, useId, useRef, useState } from 'react';
import {
  AmbientLight, Box3, Color, DirectionalLight, HemisphereLight, LoadingManager,
  Mesh, PerspectiveCamera, Scene, Sphere, Texture, Vector3, WebGLRenderer,
} from 'three';
import type { Material, Object3D } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { TourAsset } from '../lib/tours';

function disposeScene(scene: Object3D) {
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  scene.traverse(object => {
    if (!(object instanceof Mesh)) return;
    object.geometry.dispose();
    for (const material of [object.material].flat()) materials.add(material);
  });
  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value instanceof Texture) textures.add(value);
    }
    material.dispose();
  }
  for (const texture of textures) {
    if (typeof ImageBitmap !== 'undefined' && texture.image instanceof ImageBitmap) texture.image.close();
    texture.dispose();
  }
}

export default function TourViewer({
  asset, onReady,
}: { asset: TourAsset; onReady?: (revisionId: string) => void }) {
  const container = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const control = useRef<OrbitControls | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const instructionsId = useId();
  const { revisionId, glbUrl } = asset;

  useEffect(() => {
    const element = canvas.current;
    const frame = container.current;
    if (!element || !frame) return;
    const scene = new Scene();
    const camera = new PerspectiveCamera(48, 1, 0.01, 100);
    const abort = new AbortController();
    const manager = new LoadingManager();
    manager.setURLModifier(url => {
      if (/^(blob|data):/i.test(url)) return url;
      throw new Error('This model is missing an embedded resource.');
    });
    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({ canvas: element, antialias: true });
    } catch {
      setStatus('error');
      return;
    }

    const controls = new OrbitControls(camera, element);
    control.current = controls;
    controls.cursorStyle = 'grab';
    controls.enabled = false;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    scene.background = new Color('#f6eeeb');
    scene.add(new AmbientLight(0xffffff, 0.35));
    scene.add(new HemisphereLight(0xfff9ee, 0x82887b, 1.9));
    const key = new DirectionalLight(0xfff0da, 2.1);
    key.position.set(0.5, 2, 1.5);
    scene.add(key);

    const render = () => renderer.render(scene, camera);
    controls.addEventListener('change', render);
    const resize = () => {
      const width = Math.max(frame.clientWidth, 1);
      const height = Math.max(frame.clientHeight, 1);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      render();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(frame);
    resize();

    function onKeyDown(event: KeyboardEvent) {
      if (!controls.enabled || event.ctrlKey || event.metaKey || event.altKey) return;
      const keySteps: Record<string, [number, number]> = {
        ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1],
      };
      const step = keySteps[event.key];
      if (step) {
        if (event.shiftKey) controls.pan(28 * step[0], 28 * step[1]);
        else {
          if (step[0]) controls.rotateLeft(0.15 * step[0]);
          if (step[1]) controls.rotateUp(0.15 * step[1]);
        }
      } else if (event.key === '+' || event.key === '=') controls.dollyIn(0.83);
      else if (event.key === '-') controls.dollyOut(0.83);
      else if (event.key === 'Home') controls.reset();
      else return;
      event.preventDefault();
    }

    function onContextLost(event: Event) {
      event.preventDefault();
      controls.enabled = false;
      setStatus('error');
    }
    element.addEventListener('keydown', onKeyDown);
    element.addEventListener('webglcontextlost', onContextLost);

    async function load() {
      const response = await fetch(glbUrl, { signal: abort.signal, referrerPolicy: 'no-referrer' });
      if (!response.ok) throw new Error('Could not download the tour.');
      const buffer = await response.arrayBuffer();
      if (abort.signal.aborted) return;
      const model = await new GLTFLoader(manager).parseAsync(buffer, '');
      if (abort.signal.aborted || renderer.getContext().isContextLost()) {
        disposeScene(model.scene);
        return;
      }

      const bounds = new Box3().setFromObject(model.scene).getBoundingSphere(new Sphere());
      if (!Number.isFinite(bounds.radius) || bounds.radius <= 0) {
        disposeScene(model.scene);
        throw new Error('The tour has no usable geometry.');
      }
      const radius = bounds.radius;
      model.scene.position.sub(bounds.center).multiplyScalar(1 / radius);
      model.scene.scale.multiplyScalar(1 / radius);
      scene.add(model.scene);

      const vertical = camera.fov * Math.PI / 360;
      const horizontal = Math.atan(Math.tan(vertical) * camera.aspect);
      const distance = 1.11 / Math.sin(Math.min(vertical, horizontal));
      camera.position.copy(new Vector3(1.3, 1.05, 1.6).setLength(distance));
      camera.far = Math.max(100, distance * 4);
      camera.updateProjectionMatrix();
      controls.target.set(0, 0, 0);
      controls.minDistance = 0.12;
      controls.maxDistance = Math.max(9, distance * 3);
      controls.update();
      controls.saveState();
      controls.enabled = true;
      render();
      setStatus('ready');
      onReady?.(revisionId);
    }
    void load().catch(() => {
      if (!abort.signal.aborted) setStatus('error');
    });

    return () => {
      abort.abort();
      control.current = null;
      observer.disconnect();
      element.removeEventListener('keydown', onKeyDown);
      element.removeEventListener('webglcontextlost', onContextLost);
      controls.removeEventListener('change', render);
      controls.dispose();
      disposeScene(scene);
      renderer.dispose();
    };
  }, [glbUrl, onReady, revisionId]);

  return <div className="tour-viewer">
    <div className="tour-canvas-frame" ref={container} hidden={status === 'error'}>
      <canvas ref={canvas} tabIndex={status === 'ready' ? 0 : -1}
        aria-label="Interactive 3D room" aria-describedby={instructionsId} />
      {status === 'loading' && <p className="tour-canvas-status" role="status">Loading 3D tour…</p>}
    </div>
    {status === 'error' && <p className="tour-feedback" role="alert">The 3D tour couldn’t open on this device. The listing photos are still available.</p>}
    {status === 'ready' && <>
      <div className="tour-actions" role="group" aria-label="3D view controls">
        <button type="button" className="button secondary" onClick={() => control.current?.dollyIn(0.83)}>Zoom in</button>
        <button type="button" className="button secondary" onClick={() => control.current?.dollyOut(0.83)}>Zoom out</button>
        <button type="button" className="button secondary" onClick={() => control.current?.reset()}>Reset view</button>
      </div>
      <p className="tour-help" id={instructionsId}>Drag or use arrow keys to rotate. Use two fingers or Shift + arrow keys to pan. Pinch or use + and − to zoom.</p>
    </>}
  </div>;
}
