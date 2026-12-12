// Chairlift rendering (towers, terminals, bull wheels, sagging haul rope, moving chairs) and chair
// transforms for riders. Chair motion comes from shared/lifts.ts on the shared lift clock.
import * as THREE from 'three/webgpu';
import { LiftPath, LiftDef, GAUGE, HANGER, LOAD_OFFSET, TOP_HUT_OUTSIDE } from '../../../shared/lifts';
import type { Collider } from '../../../shared/collision';
import { LiftStations } from '../../../shared/liftStations';
import { LiftClock } from '../../../shared/liftClock';
import type { TerrainProbe } from '../../../shared/skiPhysics';
import { SeatedRiders } from '../skier/seatedGeometry';
import { primoAsset } from './primoAsset';
import { buildChairModel, chairMaterials, numberedChairPlates, BAR_PIVOT, type ChairMotion, type ChairPart } from './chairModel';
import { buildHut, buildTerminal, buildTower, liftStyle, type LiftCollider } from './liftStructures';
import { cableLoopGeometry } from './cableGeometry';
import { stepChairSwing, swingEnergy, type ChairSwing } from '../../../shared/chairSwing';
import { makeGuest, guestLook, rng, type Guest, type GuestLook } from '../world/guests';


const rope = new THREE.MeshStandardNodeMaterial({ color: 0x2b2b2b, roughness: 0.6, metalness: 0.5 });

const RIDER_PALETTE = [0xd33a2c, 0x1f6fd1, 0xf2b705, 0x2e9e44, 0x7b3fbf, 0xff6f91, 0x222222, 0x1aa3a3, 0xe86a1a, 0x5b6b7a];
interface Trip { guests: (Guest | undefined)[]; until: number }

// Each cable section can be culled independently by the player camera and by each sun cascade.
const CHAIR_SECTION = 160;
const unitScale = new THREE.Vector3(1, 1, 1);
class ChairBatch {
  readonly parts: { mesh: THREE.InstancedMesh; motion: ChairMotion }[] = [];
  readonly matrices = new Map<ChairMotion, THREE.InstancedBufferAttribute>();
  readonly sphere = new THREE.Sphere();
  private grips = new THREE.Box3();
  private reach = 0;
  count = 0;

  constructor(parts: ChairPart[], materials: ReturnType<typeof chairMaterials>, capacity: number, parent: THREE.Group, detail: string) {
    for (const part of parts) {
      const mesh = new THREE.InstancedMesh(part.geometry, materials[part.finish], capacity);
      mesh.name = `${part.name}-${detail}`;
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.boundingSphere = this.sphere;
      mesh.count = 0;
      mesh.visible = false;
      const shared = this.matrices.get(part.motion);
      if (shared) mesh.instanceMatrix = shared;
      else this.matrices.set(part.motion, mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage));
      const bounds = part.geometry.boundingSphere!;
      const pivot = part.motion === 'restraint' ? Math.hypot(BAR_PIVOT.x, BAR_PIVOT.y, BAR_PIVOT.z) : 0;
      this.reach = Math.max(this.reach, pivot + bounds.center.length() + bounds.radius);
      this.parts.push({ mesh, motion: part.motion });
      parent.add(mesh);
    }
  }

  begin() { this.count = 0; this.grips.makeEmpty(); }

  add(position: THREE.Vector3, body: THREE.Matrix4, grip: THREE.Matrix4, bar: THREE.Matrix4) {
    this.grips.expandByPoint(position);
    const i = this.count++;
    for (const [motion, attribute] of this.matrices) {
      (motion === 'grip' ? grip : motion === 'restraint' ? bar : body).toArray(attribute.array, i * 16);
    }
    return i;
  }

  end() {
    if (this.count) {
      this.grips.getBoundingSphere(this.sphere);
      this.sphere.radius += this.reach;
      for (const attr of this.matrices.values()) {
        attr.clearUpdateRanges();
        attr.addUpdateRange(0, this.count * 16);
        attr.needsUpdate = true;
      }
    }
    for (const { mesh } of this.parts) {
      mesh.count = this.count;
      mesh.visible = this.count > 0;
    }
  }
}

export class LiftSystem {
  readonly group = new THREE.Group();
  readonly paths: LiftPath[] = [];
  readonly colliders: Collider[] = [];
  private chairMeshes: { near: ChairBatch; far: ChairBatch[]; labels: THREE.InstancedMesh }[] = [];
  /** Ambient riders: per lift, list of (chair, seat) occupied by other (non-player) skiers. */
  private riders: { batches: SeatedRiders; slots: { chair: number; seat: number }[]; colors: Float32Array }[] = [];
  private passengerChairs: Set<number>[] = [];
  /** Who is actually sitting on each chair trip: boarded from a lift line, or a regular seen from the start. */
  private trips = new Map<string, Trip>();
  readonly clocks: LiftClock[] = [];
  private frameTimes: number[] | null = null;
  clockOffset = 0; // test-time offset; network synchronization uses clock
  /** Outside Resort Day operating hours: nobody boards, the chairs run empty. */
  closed = false;
  private m4 = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private gripPosition = new THREE.Vector3();
  private e = new THREE.Euler();
  private spinners: { lift: number; object: THREE.Object3D; speed: number; radius: number; direction: number }[] = [];
  private swings = new Map<string, { state: ChairSwing; at: number; updated: number }>();
  private reservedTrips = new Map<string, number>();

  setChairSwing(lift: number, chair: number, state: ChairSwing, source = 'local') {
    const now = performance.now() / 1000;
    this.swings.set(`${lift}/${chair}/${source}`, { state: { ...state }, at: now, updated: now });
  }

  chairSwing(lift: number, chair: number) {
    let selected: ChairSwing | undefined;
    for (const [key, motion] of this.swings) if (key.startsWith(`${lift}/${chair}/`) && (!selected || swingEnergy(motion.state) > swingEnergy(selected))) selected = motion.state;
    return selected;
  }

  constructor(defs: LiftDef[]) {
    this.group.name = 'lifts';
    for (const def of defs) {
      const path = new LiftPath(def);
      this.paths.push(path);
      this.clocks.push(new LiftClock());
      this.buildStatic(path);
      const carrier = def.name === 'Primo' && def.seats === 4 ? primoAsset : undefined;
      const materials = carrier?.materials ?? chairMaterials(def.name);
      const near = new ChairBatch(carrier?.near ?? buildChairModel(def.name, def.seats, true), materials, path.chairCount, this.group, 'near');
      const farParts = carrier?.far ?? buildChairModel(def.name, def.seats, false);
      const far = Array.from({ length: Math.ceil(path.horiz / CHAIR_SECTION) }, () =>
        new ChairBatch(farParts, materials, path.chairCount, this.group, 'far'));
      const labels = numberedChairPlates(def.name, path.chairCount);
      labels.instanceMatrix = near.matrices.get('body')!;
      labels.frustumCulled = true;
      labels.boundingSphere = near.sphere;
      this.group.add(labels);
      this.chairMeshes.push({ near, far, labels });
      // about a third of the chairs carry 1-3 riders (deterministic per lift)
      let seed = def.name.length * 7919;
      const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      const slots: { chair: number; seat: number }[] = [];
      for (let c = 0; c < path.chairCount; c++) {
        if (rnd() > 0.34) continue;
        const n = 1 + Math.floor(rnd() * Math.min(3, def.seats));
        const start = Math.floor(rnd() * (def.seats - n + 1));
        for (let k = 0; k < n; k++) slots.push({ chair: c, seat: start + k });
      }
      const batches = new SeatedRiders(slots.length, this.group);
      const col = new THREE.Color();
      // default look of each seat's regular rider, used until someone from a lift line boards that chair
      const riderColors = new Float32Array(slots.length * 3);
      for (let i = 0; i < slots.length; i++) col.setHex(RIDER_PALETTE[Math.floor(rnd() * RIDER_PALETTE.length)]).toArray(riderColors, i * 3);
      this.riders.push({ batches, slots, colors: riderColors });
      this.passengerChairs.push(new Set(slots.map(s => s.chair)));
    }
  }

  now(lift?: number) { return (lift === undefined ? Date.now() / 1000 : this.frameTimes?.[lift] ?? this.clocks[lift].now()) + this.clockOffset; }
  beginFrame() { this.frameTimes = this.clocks.map(clock => clock.now()); }
  endFrame() { this.frameTimes = null; }

  /** Seats taken by ambient riders on a chair (the crowd queue boards exactly these). */
  riderSeats(li: number, chair: number) {
    if (this.closed || (this.reservedTrips.get(`${li}/${chair}`) ?? 0) > this.now(li)) return [];
    const R = this.riders[li];
    return R ? R.slots.filter((s) => s.chair === chair).map((s) => s.seat) : [];
  }

  /** Keep a chair trip free of ambient riders (a lesson group or other scripted party is aboard). */
  reserveTrip(li: number, chair: number) {
    const now = this.now(li), path = this.paths[li];
    this.reservedTrips.set(`${li}/${chair}`, now + path.remainingRideTime(chair, now) + 1);
  }

  private trip(li: number, chair: number) {
    const key = `${li}/${chair}`;
    let trip = this.trips.get(key);
    if (!trip) {
      const now = this.now(li);
      trip = { guests: [], until: now + this.paths[li].remainingRideTime(chair, now) + 3 };
      this.trips.set(key, trip);
    }
    return trip;
  }

  /** A guest from a lift line sat down in this seat as the chair passed the load line. */
  assignRider(li: number, chair: number, seat: number, guest: Guest) {
    const key = `${li}/${chair}`, now = this.now(li);
    const trip = this.trips.get(key);
    // a stale trip from the previous lap is replaced by the people boarding now
    if (!trip || trip.until < now + 1) this.trips.delete(key);
    this.trip(li, chair).guests[seat] = guest;
  }

  /** The person in this seat. A chair nobody was seen boarding carries its regular rider. */
  riderGuest(li: number, chair: number, seat: number) {
    const trip = this.trip(li, chair);
    let g = trip.guests[seat];
    if (!g) {
      const R = this.riders[li], k = R ? R.slots.findIndex((s) => s.chair === chair && s.seat === seat) : -1;
      const jacket = k >= 0 ? new THREE.Color().fromArray(R.colors, k * 3).getHex() : RIDER_PALETTE[(chair + seat) % RIDER_PALETTE.length];
      g = trip.guests[seat] = makeGuest(riderSeed(li, chair, seat), { jacket });
    }
    return g;
  }

  /** The rider stands up at the unload line and becomes a skier: hand them over and clear the seat. */
  takeRider(li: number, chair: number, seat: number) {
    const g = this.riderGuest(li, chair, seat);
    const trip = this.trips.get(`${li}/${chair}`);
    if (trip) trip.guests[seat] = undefined;
    return g;
  }

  /** Chairs whose grip passed loop position `u` during (t0, t1]. */
  chairsPassing(li: number, u: number, t0: number, t1: number) {
    const path = this.paths[li], out: number[] = [];
    const travel = (t1 - t0) * path.def.speed;
    if (travel <= 0 || travel > path.spacing) return out;
    for (let i = 0; i < path.chairCount; i++) {
      const d = ((u - path.chairU(i, t0)) % path.loopLen + path.loopLen) % path.loopLen;
      if (d > 0 && d <= travel) out.push(i);
    }
    return out;
  }

  buildStationSurfaces(terrain: TerrainProbe) {
    const stations = new LiftStations(this.paths, terrain);
    const mat = new THREE.MeshStandardNodeMaterial({ color: 0xe8f0f4, roughness: 0.95 });
    const group = new THREE.Group(); group.name = 'station-snow';
    for (const ramp of stations.ramps) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(ramp.positions, 3));
      geometry.setIndex(ramp.indices); geometry.computeVertexNormals();
      const mesh = new THREE.Mesh(geometry, mat); mesh.receiveShadow = true;
      mesh.userData.keep = true; // preserve the snow shader's grooming attribute through static batching
      mesh.name = `${ramp.path.def.name}-${ramp.top ? 'unload' : 'load'}-snow-ramp`;
      group.add(mesh);
    }
    this.group.add(group);
    this.group.traverse(o => {
      if (o.userData.loadStripe) o.position.y = stations.height(o.position.x, o.position.z) + 0.025;
    });
    return stations;
  }

  /** Re-seat ground-standing props once fine terrain is loaded (huts sit on the uphill corner of their footprint). */
  settle(height: (x: number, z: number) => number) {
    this.group.traverse((o) => {
      const kind = o.userData.settle;
      if (!kind) return;
      let gmax = -Infinity;
      for (const [dx, dz] of [[-1.6, -1.8], [1.6, -1.8], [-1.6, 1.8], [1.6, 1.8], [0, 0]]) gmax = Math.max(gmax, height(o.position.x + dx, o.position.z + dz));
      const oldY = o.position.y;
      if (kind === 'floor') o.position.y = gmax + 0.12;
      else if (kind === 'hut') o.position.y = gmax + 1.3;
      else if (kind === 'footing') o.position.y = gmax - 1.6;
      else o.position.y = gmax + 3.2;
      if (o.userData.hutCollider) o.userData.hutCollider.top += o.position.y - oldY;
    });
  }

  private buildStatic(path: LiftPath) {
    const def = path.def;
    const g = new THREE.Group();
    g.name = def.name;
    const yaw = Math.atan2(-path.ax, -path.az); // heading facing uphill
    // towers and terminals: per-lift reconstructions from photo surveys (liftStructures.ts)
    const style = liftStyle(def.name);
    let towerIndex = 0;
    const place = (obj: THREE.Object3D, x: number, y: number, z: number, dx: number, dz: number, local: LiftCollider[], top: number) => {
      const th = Math.atan2(dx, dz), c = Math.cos(th), sn = Math.sin(th);
      obj.position.set(x, y, z); obj.rotation.y = th; g.add(obj);
      for (const l of local) {
        const px = x + l.x * c + l.z * sn, pz = z - l.x * sn + l.z * c, ceiling = l.top === undefined ? top : y + l.top;
        this.colliders.push(l.hx === undefined ? { type: 'cyl', x: px, z: pz, r: l.r!, top: ceiling }
          : { type: 'box', x: px, z: pz, hx: l.hx, hz: l.hz!, yaw: th, top: ceiling });
      }
    };
    for (const s of def.supports) {
      const p = path.ropePoint(s.s, 0);
      if (s.kind === 'tower') {
        const incoming = (path.cableY(s.s) - path.cableY(s.s - 1)) / 1;
        const outgoing = (path.cableY(s.s + 1) - path.cableY(s.s)) / 1;
        const pitch = Math.atan((incoming + outgoing) / 2);
        const t = buildTower(style, s.cable - s.ground, towerIndex++, 1.5, pitch, outgoing > incoming);
        place(t.object, p.x, s.ground, p.z, path.ax, path.az, t.colliders, s.cable);
      } else {
        const top = s.kind === 'top';
        const cableAt = (z: number) => {
          const h = top ? path.horiz - z : z, dir = top ? -1 : 1;
          return { height: path.cableY(h) - s.ground, pitch: Math.atan2(path.cableY(h + dir) - path.cableY(h - dir), 2) };
        };
        const t = buildTerminal(style, top, s.cable - s.ground, 2.5, cableAt);
        t.object.name = `${def.name}-${top ? 'top' : 'bottom'}-${t.kind}-terminal`;
        place(t.object, p.x, s.ground, p.z, top ? -path.ax : path.ax, top ? -path.az : path.az, t.colliders, s.cable + 2);
        // The upper operator looks across the stand-up table from outside the loaded strand.
        const hutSide = top ? path.uphillSide : -1;
        const hutDistance = GAUGE / 2 + (top ? TOP_HUT_OUTSIDE : 4.5);
        const hutX = p.x + path.rx * hutSide * hutDistance + path.ax * (top ? -3 : 3);
        const hutZ = p.z + path.rz * hutSide * hutDistance + path.az * (top ? -3 : 3);
        const hut = buildHut(style, top);
        hut.object.position.set(hutX, s.ground, hutZ);
        hut.object.rotation.y = Math.atan2(-hutSide * path.rx, -hutSide * path.rz);
        hut.object.userData.settle = 'floor';
        g.add(hut.object);
        const e = Math.max(hut.hx, hut.hz);
        const hutCollider: Collider = { type: 'box', x: hutX, z: hutZ, hx: e, hz: e, yaw, top: s.ground + hut.height };
        hut.object.userData.hutCollider = hutCollider;
        this.colliders.push(hutCollider);
      }
    }
    const cable = new THREE.Mesh(cableLoopGeometry(path), rope);
    cable.name = `${def.name}-complete-haul-rope`; g.add(cable);
    // load line marker (painted stripe on the snow)
    const lp = path.ropePoint(LOAD_OFFSET, 1);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.02, 0.18), new THREE.MeshStandardNodeMaterial({ color: 0xd42020, roughness: 0.6 }));
    stripe.position.set(lp.x, def.supports[0].ground + 0.03, lp.z); stripe.rotation.y = yaw;
    stripe.userData.loadStripe = true;
    g.add(stripe);
    g.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).receiveShadow = true; });
    g.traverse(o => {
      if (o.userData.spin) this.spinners.push({ lift: this.paths.indexOf(path), object: o, speed: def.speed, radius: o.userData.spin.radius, direction: path.uphillSide });
    });
    this.group.add(g);
  }

  /** Seat transform of a chair at time t. Returns position of the seat surface center for seatIndex. */
  seatTransform(lift: number, chair: number, seat: number, t: number, outPos: THREE.Vector3) {
    const path = this.paths[lift];
    const lp = path.seatPoint(chair, seat, t);
    outPos.set(lp.p.x, lp.p.y, lp.p.z);
    return { heading: lp.heading, uphill: lp.uphill, h: lp.h };
  }

  update(occupied: { lift: number; chair: number }[] = [], viewer?: THREE.Vector3) {
    const t = this.now();
    // An occupied trip stays empty of ambient passengers even if its player falls,
    // teleports or disconnects. Do not conjure a replacement halfway up the mountain.
    for (const r of occupied) {
      const path = this.paths[r.lift], now = this.now(r.lift);
      this.reservedTrips.set(`${r.lift}/${r.chair}`, now + path.remainingRideTime(r.chair, now) + 1);
    }
    for (const [key, until] of this.reservedTrips) if (this.now(Number(key.split('/')[0])) >= until) this.reservedTrips.delete(key);
    for (const [key, trip] of this.trips) if (this.now(Number(key.split('/')[0])) >= trip.until) this.trips.delete(key);
    const realTime = performance.now() / 1000;
    for (const [key, motion] of this.swings) {
      if (realTime - motion.at > .1) stepChairSwing(motion.state, { right: 0, forward: 0 }, realTime - motion.updated, false);
      motion.updated = realTime;
      if (realTime - motion.at > 60) this.swings.delete(key);
    }
    for (const wheel of this.spinners) wheel.object.rotation.y = ((this.now(wheel.lift) * wheel.speed / wheel.radius) % (Math.PI * 2)) * wheel.direction;
    for (let li = 0; li < this.paths.length; li++) {
      const t = this.now(li);
      const path = this.paths[li];
      const models = this.chairMeshes[li];
      const bar = new THREE.Matrix4(), grip = new THREE.Matrix4(), local = new THREE.Matrix4();
      models.near.begin();
      for (const batch of models.far) batch.begin();
      const labelUV = models.labels.geometry.getAttribute('labelUV') as THREE.InstancedBufferAttribute;
      const cols = models.labels.userData.atlasColumns, rows = models.labels.userData.atlasRows;
      for (let i = 0; i < path.chairCount; i++) {
        const u = path.chairU(i, t), lp = path.loopPoint(u);
        const bank = path.chairBank(u);
        const swing = this.chairSwing(li, i);
        this.e.set(swing?.pitch ?? 0, lp.heading, bank + (swing?.roll ?? 0), 'YXZ'); this.q.setFromEuler(this.e);
        this.gripPosition.set(lp.p.x, lp.p.y, lp.p.z);
        this.m4.compose(this.gripPosition, this.q, unitScale);
        bar.copy(this.m4).multiply(local.makeTranslation(BAR_PIVOT.x, BAR_PIVOT.y, BAR_PIVOT.z));
        const hasRiders = this.reservedTrips.has(`${li}/${i}`) || (!this.closed && this.passengerChairs[li].has(i));
        bar.multiply(local.makeRotationX(path.restraintAngle(lp.h, lp.uphill, hasRiders)));
        const next = path.loopPoint(u + .1).p;
        const pitch = Math.atan2(next.y - lp.p.y, Math.hypot(next.x - lp.p.x, next.z - lp.p.z));
        // The carrier swings below the grip. The grip stays aligned to the cable.
        this.e.set(pitch, lp.heading, 0, 'YXZ'); this.q.setFromEuler(this.e);
        grip.compose(this.gripPosition, this.q, unitScale);
        const near = !viewer || Math.hypot(viewer.x - lp.p.x, viewer.y - lp.p.y, viewer.z - lp.p.z) < 90 || occupied.some(o => o.lift === li && o.chair === i);
        const batch = near ? models.near : models.far[Math.min(models.far.length - 1, Math.floor(lp.h / CHAIR_SECTION))];
        const instance = batch.add(this.gripPosition, this.m4, grip, bar);
        if (near) {
          labelUV.setXY(instance, (i % cols) / cols, (rows - 1 - Math.floor(i / cols)) / rows);
        }
      }
      models.near.end();
      for (const batch of models.far) batch.end();
      models.labels.count = models.near.count;
      models.labels.visible = models.near.count > 0;
      labelUV.needsUpdate = true;
      // ambient riders sit on their chairs on the way up; hidden on the way down
      const R = this.riders[li];
      R.batches.begin();
      if (!this.closed) {
        const p = new THREE.Vector3(), color = new THREE.Color();
        R.slots.forEach((slot, k) => {
          const info = this.seatTransform(li, slot.chair, slot.seat, t, p);
          const trip = `${li}/${slot.chair}`;
          if (!info.uphill || info.h < LOAD_OFFSET + .2 || info.h >= path.unloadH || this.reservedTrips.has(trip)) return;
          const look = this.trips.get(trip)?.guests[slot.seat]?.look
            ?? regularLook(li, slot.chair, slot.seat, color.fromArray(R.colors, k * 3).getHex());
          this.e.set(0, info.heading, 0, 'YXZ'); this.q.setFromEuler(this.e);
          const near = !viewer || p.distanceToSquared(viewer) < 62 * 62;
          R.batches.seat(look,p,this.q,near,realTime,
            near ? THREE.MathUtils.smoothstep(Math.min(info.h-LOAD_OFFSET,path.unloadH-info.h),3,14) : 0);
        });
      }
      R.batches.end();
    }
  }
}

// A seat's regular rider: the same seeded look riderGuest() gives them when they step off the chair.
const regularLooks = new Map<string, GuestLook>();
function regularLook(li: number, chair: number, seat: number, jacket: number) {
  const key = `${li}/${chair}/${seat}`;
  let look = regularLooks.get(key);
  if (!look) regularLooks.set(key, look = guestLook(riderSeed(li, chair, seat), { jacket }));
  return look;
}
function riderSeed(li: number, chair: number, seat: number) { return rng(li * 7907 + chair * 131 + seat * 17 + 1); }
