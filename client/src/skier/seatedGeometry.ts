// Offline-baked poses of the dressed skier. The two headwear shapes and two distances share
// geometry across all lifts; a changing seat only uploads its transform and its guest's colours.
import * as THREE from 'three/webgpu';
import { attribute, mix, positionGeometry, positionLocal, smoothstep, sin, cos, vec3 } from 'three/tsl';
import { clothingSurface, faceStyle, guestBuild, jacketAccent } from './winterClothing';
import { fetchCharacterAsset } from './humanBody';
import type { GuestLook } from '../world/guests';

const geometry: THREE.BufferGeometry[] = [];
const materials: THREE.MeshStandardNodeMaterial[] = [];

export async function loadSeatedRiders() {
  if (geometry.length) return;
  const data = await fetchCharacterAsset<{ version: number; meshes: { vertices: number[]; index: number[] }[] }>(
    new URL('./assets/chair-riders.json.gz', import.meta.url),
  );
  if (data.version !== 1 || data.meshes.length !== 4) throw new Error('Invalid chair passenger geometry');
  for (const mesh of data.meshes) {
    const g = new THREE.BufferGeometry();
    const buffer = new THREE.InterleavedBuffer(new Float32Array(mesh.vertices), 17);
    const attr = (name: string, size: number, offset: number) =>
      g.setAttribute(name, new THREE.InterleavedBufferAttribute(buffer, size, offset));
    attr('position', 3, 0);
    attr('normal', 3, 3);
    attr('color', 3, 6);
    attr('uv', 2, 9);
    attr('mask', 3, 11); // jacket, skin, headwear
    attr('finish', 3, 14); // roughness, metalness, clothing atlas coverage
    g.setIndex(mesh.index);
    geometry.push(g);
  }
}

function riderMaterial(near: boolean) {
  const key = Number(near);
  if (materials[key]) return materials[key];
  const material = materials[key] = new THREE.MeshStandardNodeMaterial();
  if (near) {
    // Work in the chair's unrotated seat space, then rotate the offset to
    // instance space. A passenger's headgear and skis share the same motion.
    const p = positionGeometry, pose = attribute('riderMotion','vec4');
    const yaw = smoothstep(.61,.77,p.y).mul(pose.z);
    // Use one rotation below the shin, including the full ski and both tips.
    const pitch = smoothstep(.015,.185,p.y.negate()).mul(pose.w);
    const dx = p.z.sub(.045).mul(sin(yaw)).add(p.x.mul(cos(yaw).sub(1)));
    const dz = p.x.mul(sin(yaw)).negate().add(p.z.sub(.045).mul(cos(yaw).sub(1)))
      .add(p.y.mul(sin(pitch))).add(p.z.add(.41).mul(cos(pitch).sub(1)));
    const dy = p.y.mul(cos(pitch).sub(1)).sub(p.z.add(.41).mul(sin(pitch)));
    material.positionNode = positionLocal.add(vec3(dx.mul(pose.x).add(dz.mul(pose.y)),dy,dz.mul(pose.x).sub(dx.mul(pose.y))));
  }
  const mask = attribute('mask', 'vec3'),
    finish = attribute('finish', 'vec3');
  const cloth = clothingSurface(
    attribute('riderColor', 'vec3'),
    attribute('riderAccent', 'vec3'),
    attribute('riderSkin', 'vec3'),
    attribute('riderFace', 'float'),
    mask.x,
    mask.y,
    finish.z,
  );
  material.colorNode = cloth.colorNode.mul(mix(vec3(1), attribute('riderHat', 'vec3'), mask.z));
  material.roughnessNode = finish.x.add(cloth.roughnessDelta);
  material.metalnessNode = finish.y;
  return material;
}

const appearances = new WeakMap<GuestLook, { paint: Float32Array; size: THREE.Vector3 }>();
function appearance(look: GuestLook) {
  let saved = appearances.get(look);
  if (!saved) {
    const jacket = new THREE.Color(look.jacket);
    const paint = new Float32Array(13);
    jacket.toArray(paint, 0);
    jacketAccent(jacket, new THREE.Color(),look.hatColor).toArray(paint, 3);
    paint.set(look.skin, 6);
    new THREE.Color(look.hatColor).toArray(paint, 9);
    paint[12] = faceStyle(look.jacket, look.scale,look.hatColor);
    saved = { paint, size: guestBuild(new THREE.Vector3(), look.jacket, look.hatColor, look.scale) };
    appearances.set(look, saved);
  }
  return saved;
}

export class SeatedRiders {
  readonly meshes: THREE.InstancedMesh[];
  private paints: THREE.InstancedInterleavedBuffer[] = [];
  private matrix = new THREE.Matrix4();

  constructor(capacity: number, parent: THREE.Group) {
    if (geometry.length !== 4) throw new Error('Load the chair passengers before building lifts');
    this.meshes = geometry.map((template, index) => {
      // A lift owns its instance attributes, but all lifts point to the same baked vertex buffers.
      const g = new THREE.BufferGeometry();
      g.setIndex(template.index);
      for (const [name, attr] of Object.entries(template.attributes)) g.setAttribute(name, attr);
      const near = index % 2 === 0;
      const stride = near ? 17 : 13;
      const paint = new THREE.InstancedInterleavedBuffer(new Float32Array(capacity * stride), stride).setUsage(
        THREE.StreamDrawUsage,
      );
      for (const [i, name] of ['riderColor', 'riderAccent', 'riderSkin', 'riderHat'].entries())
        g.setAttribute(name, new THREE.InterleavedBufferAttribute(paint, 3, i * 3));
      g.setAttribute('riderFace', new THREE.InterleavedBufferAttribute(paint, 1, 12));
      if (near) g.setAttribute('riderMotion', new THREE.InterleavedBufferAttribute(paint,4,13));
      this.paints.push(paint);
      const m = new THREE.InstancedMesh(g, riderMaterial(near), capacity);
      m.name = `chair-riders-${index < 2 ? 'helmet' : 'beanie'}-${index % 2 ? 'far' : 'near'}`;
      m.count = 0;
      m.frustumCulled = false;
      m.castShadow = index % 2 === 0;
      m.receiveShadow = true;
      m.instanceMatrix.setUsage(THREE.StreamDrawUsage);
      parent.add(m);
      return m;
    });
  }

  begin() {
    for (const m of this.meshes) m.count = 0;
  }
  seat(look: GuestLook, position: THREE.Vector3, rotation: THREE.Quaternion, near: boolean, time: number, freedom: number) {
    const index = (look.hat === 'beanie' ? 2 : 0) + (near ? 0 : 1),
      mesh = this.meshes[index];
    const { paint, size } = appearance(look);
    mesh.setMatrixAt(mesh.count, this.matrix.compose(position, rotation, size));
    const buffer = this.paints[index], data = buffer.array as Float32Array;
    const offset = mesh.count * buffer.stride;
    data.set(paint,offset);
    if (near) {
      const phase = ((look.jacket ^ look.hatColor) & 255)*.191;
      const t = time + phase;
      data[offset+13] = 1-2*rotation.y*rotation.y;
      data[offset+14] = 2*rotation.y*rotation.w;
      data[offset+15] = freedom*(.21*Math.sin(t*.44)+.108*Math.sin(t*1.12));
      data[offset+16] = freedom*.064*Math.sin(t*2.31)*Math.cos(.51*t);
    }
    mesh.count++;
  }
  end() {
    for (const [i, m] of this.meshes.entries()) {
      m.visible = m.count > 0;
      if (m.visible) {
        for (const stream of [m.instanceMatrix, this.paints[i]]) {
          stream.clearUpdateRanges();
          stream.addUpdateRange(0, m.count * (stream === m.instanceMatrix ? 16 : this.paints[i].stride));
          stream.needsUpdate = true;
        }
      }
    }
  }
}
