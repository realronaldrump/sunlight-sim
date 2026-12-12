/** Make a winter-clothed human from the CC0 MakeHuman/MPFB anatomical mesh.
 * Source and derived mesh are CC0. Original download stays in data/raw/.
 * Rebuild with npm run data:skier. The Blender pass replaces all covered body regions with tailored, weighted panels.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const source = 'https://www.innerscene.com/api/library/human-base-mesh-with-editable-53-bone-rig-8e7c8ab1/download';
const rawPath = 'data/raw/characters/human-base-rigged.glb';
await mkdir('data/raw/characters', { recursive: true });
let raw: Buffer;
try { raw = await readFile(rawPath); } catch {
  const response = await fetch(source);
  if (!response.ok) throw new Error(`Human source download: ${response.status}`);
  raw = Buffer.from(await response.arrayBuffer()); await writeFile(rawPath, raw);
}
const expectedHash = 'f3cd655e44af0a79786b1b4349c4acf1ae342fe6bd0d5fc714e68470dea1b429';
if (createHash('sha256').update(raw).digest('hex') !== expectedHash) throw new Error('Human source changed. Review its license and geometry before updating the pinned SHA-256.');
const gltf = await new GLTFLoader().parseAsync(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer, '');
gltf.scene.updateMatrixWorld(true);
let body!: THREE.SkinnedMesh;
gltf.scene.traverse(o => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) body = o as THREE.SkinnedMesh; });
if (!body) throw new Error('Source must have an anatomical skinned mesh');
const g = body.geometry.clone();
// Source faces +Z. Game faces -Z. Scale to a 1.77 m adult before helmet and boots.
const conversion = new THREE.Matrix4().makeRotationY(Math.PI).scale(new THREE.Vector3(1.05, 1.05, 1.05));
g.applyMatrix4(conversion);
// The source splits vertices along UV seams. Average normals by position before padding clothing,
// otherwise equal positions inflate in different directions and create seams and faceted cloth.
function smoothNormals(geo: THREE.BufferGeometry) {
  geo.computeVertexNormals();
  const p = geo.getAttribute('position'), n = geo.getAttribute('normal');
  const sums = new Map<string, THREE.Vector3>();
  const key = (i: number) => `${p.getX(i).toFixed(5)},${p.getY(i).toFixed(5)},${p.getZ(i).toFixed(5)}`;
  for (let i = 0; i < p.count; i++) {
    const k = key(i), sum = sums.get(k) ?? new THREE.Vector3();
    sum.x += n.getX(i); sum.y += n.getY(i); sum.z += n.getZ(i); sums.set(k, sum);
  }
  for (const sum of sums.values()) sum.normalize();
  for (let i = 0; i < p.count; i++) { const v = sums.get(key(i))!; n.setXYZ(i, v.x, v.y, v.z); }
}
smoothNormals(g);
const p = g.getAttribute('position'), normal = g.getAttribute('normal');
const joints = g.getAttribute('skinIndex'), weights = g.getAttribute('skinWeight');
const names = body.skeleton.bones.map(b => b.name);
const color = new Float32Array(p.count * 3), jacket = new Float32Array(p.count), skin = new Float32Array(p.count), rough = new Float32Array(p.count);
const regions = new Uint8Array(p.count);
const v = new THREE.Vector3(), n = new THREE.Vector3();
const rgba = new THREE.Color();
const lipColor = new THREE.Color(.43, .135, .115);
const bell = (distance: number, width: number) => Math.exp(-((distance / width) ** 2));
for (let i = 0; i < p.count; i++) {
  v.fromBufferAttribute(p, i); n.fromBufferAttribute(normal, i);
  let max = -1, bone = '';
  for (let k = 0; k < 4; k++) if (weights.getComponent(i, k) > max) { max = weights.getComponent(i, k); bone = names[joints.getComponent(i, k)]; }
  const hand = /hand|index|middle|ring|pinky|thumb/.test(bone);
  const arm = /arm|clavicle/.test(bone);
  const face = !hand && !arm && v.y > 1.53;
  const neck = !hand && !arm && v.y > 1.48 && !face;
  regions[i] = face || neck || hand ? 1 : 0;
  const noise = Math.sin(i * 12.9898 + v.x * 78.233) * 43758.5453;
  const grain = noise - Math.floor(noise);
  if (neck) {
    v.addScaledVector(n, 0.008 * Math.max(0, Math.min(1, (1.53 - v.y) / 0.025))); rgba.setRGB(0.025, 0.031, 0.038); rough[i] = 0.96;
  } else if (face) {
    // Warm the cheeks, ear rims and nose. Shade the lips and sockets on the actual face.
    const ax = Math.abs(v.x), front = THREE.MathUtils.smoothstep(-v.z, .06, .115);
    const cheeks = bell(ax - .053, .028) * bell(v.y - 1.625, .024) * front;
    const nose = bell(v.x, .019) * bell(v.y - 1.62, .022) * front;
    const ears = bell(ax - .084, .013) * bell(v.y - 1.632, .033);
    const lips = bell(v.x, .024) * bell(v.y - (1.577 + .002 * Math.cos(v.x * 130)), .007) * front;
    const socket = bell(ax - .035, .024) * bell(v.y - 1.654, .012) * front;
    const warmth = cheeks + nose * .75 + ears * .6;
    rgba.setRGB(.66 + warmth * .064, .405 - warmth * .045, .284 - warmth * .018);
    rgba.lerp(lipColor, lips * .87);
    rgba.multiplyScalar((1 - .24 * socket) * (.98 + grain * .035));
    skin[i] = 1; rough[i] = .7 - lips * .17 - nose * .10;
  } else if (hand) {
    // Insulated gloves follow the actual hands and fingers.
    // Split glove leather at the knuckle pads. Use the undeformed hand frame
    // so stitching and cuff webbing move with the same fingers in first person.
    const wrist = Math.hypot(Math.abs(v.x)-.496,v.y-1.086,v.z+.207);
    const seam = bell(wrist-.081,.003) + bell(wrist-.112,.002);
    const cuff = bell(wrist-.034,.009), patch = bell(wrist-.096,.019);
    const stitch = Math.sin(780*v.z+Math.abs(v.x)*420)**4;
    v.addScaledVector(n, .0062+.003*patch+.002*cuff-.0014*seam);
    rgba.setRGB(.033,.042,.054).multiplyScalar(1+.42*patch+.12*grain-.38*seam);
    rgba.lerp(new THREE.Color(.29,.335,.38),seam*(.31+.4*stitch));
    rgba.lerp(new THREE.Color(.11,.13,.15),cuff*.82);
    rough[i] = .79-.26*patch-.22*cuff;
  }
  p.setXYZ(i, v.x, v.y, v.z);
  color.set(rgba.toArray(), i * 3);
}
// Only retain exposed anatomy and articulated gloves. The tailor packs referenced vertices.
const indices: number[] = [];
for (let i = 0; i < g.index!.count; i += 3) {
  const a = g.index!.getX(i), b = g.index!.getX(i + 1), c = g.index!.getX(i + 2);
  if (!regions[a] || !regions[b] || !regions[c]) continue;
  indices.push(a, b, c);
}
g.setIndex(indices); smoothNormals(g);
const round = (a: ArrayLike<number>, digits = 5) => Array.from(a, x => +x.toFixed(digits));
const bones = body.skeleton.bones.map(b => {
  const m = new THREE.Matrix4().multiplyMatrices(conversion, b.matrixWorld);
  const pos = new THREE.Vector3(), q = new THREE.Quaternion(), scale = new THREE.Vector3(); m.decompose(pos, q, scale);
  // Mesh vertices already carry the scale. Bone rest transforms must be rigid in the new coordinates.
  const bind = new THREE.Matrix4().compose(pos, q, new THREE.Vector3(1, 1, 1));
  return { name: b.name, parent: b.parent?.name ?? '', position: round(pos.toArray()), quaternion: round(q.toArray(), 7), inverse: round(bind.invert().elements, 8) };
});
const result = {
  version: 1, license: 'CC0-1.0', source, height: 1.77, bones,
  uv: round(g.getAttribute('uv').array),
  position: round(p.array), normal: round(g.getAttribute('normal').array), index: indices,
  skinIndex: Array.from(joints.array), skinWeight: round(weights.array),
  color: round(color, 4), jacket: Array.from(jacket), skin: Array.from(skin), roughness: round(rough, 3),
};
await writeFile('data/raw/characters/anchors.json', JSON.stringify(result));
const blender = process.env.BLENDER_PATH || (process.platform === 'darwin'
  ? '/Applications/Blender.app/Contents/MacOS/Blender' : 'blender');
execFileSync(blender, ['--background', '--factory-startup', '--offline-mode', '--python-exit-code', '1',
  '--python', 'pipeline/tailor.py'], { stdio: 'inherit' });
