// Blender exports use the same axis, scale, and local motion spaces as ChairBatch.
// Only the meshes are consumed. The simulation owns the time, grip and restraint.
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BAR_PIVOT, type ChairPart } from './chairModel';

const source = [
  new URL('./primo/Primo.glb', import.meta.url),
  new URL('./primo/Primo-far.glb', import.meta.url),
];
const motions = ['body', 'grip', 'restraint'] as const;
async function readPrimo(url: URL) {
  const asset = await new GLTFLoader().loadAsync(url.href);
  const parts = motions.map((motion): ChairPart => {
    const mesh = asset.scene.getObjectByName(motion) as THREE.Mesh<
      THREE.BufferGeometry,
      THREE.MeshStandardMaterial
    >;
    if (!mesh?.isMesh || !mesh.geometry.index || !mesh.material.map || !mesh.material.metalnessMap)
      throw new Error('Incomplete Primo mesh ' + motion);
    if (motion === 'restraint' && mesh.position.distanceTo(BAR_PIVOT) > 1e-5)
      throw new Error('Primo hinge mismatch');
    const geometry = mesh.geometry;
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return { name: 'Primo-' + motion + '-GLB', geometry, finish: 'frame', motion };
  });
  const original = (
    asset.scene.getObjectByName('body') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
  ).material;
  const frame = new THREE.MeshStandardNodeMaterial({
    map: original.map,
    metalnessMap: original.metalnessMap,
    roughnessMap: original.roughnessMap,
    metalness: 1,
    roughness: 1,
  });
  return { parts, materials: { frame, hardware: frame, vinyl: frame } };
}
export let primoAsset:
  | { near: ChairPart[]; far: ChairPart[]; materials: Awaited<ReturnType<typeof readPrimo>>['materials'] }
  | undefined;
export async function loadPrimoAsset() {
  if (primoAsset) return;
  try {
    const [near, far] = await Promise.all(source.map(readPrimo));
    primoAsset = { near: near.parts, far: far.parts, materials: near.materials };
  } catch (error) {
    console.warn('Using procedural Primo chairs', error);
  }
}
