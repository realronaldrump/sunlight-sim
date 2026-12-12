// Anatomical human skier with CC0 MakeHuman/MPFB skin and original ski equipment.
// Ski-specific two-bone IK drives the shared poses for the player, friends and ambient skiers.
import * as THREE from 'three/webgpu';
import { gestureMotion, gestureWrist, skiStyle } from './actorMotion';
import type { Persona } from '../../../shared/skiBot';
import { HumanBody } from './humanBody';
import { holdPole, skiBoot, skiWithBindings, skiPole, jacketCollar } from './skiEquipment';
import { headwear, tintHeadwear, type Hat } from './headwear';
import { guestBuild } from './winterClothing';
import { SkiContacts, type SnowSurface } from './skiContact';

export interface SkierPose {
  speed: number;     // m/s
  edge: number;      // rad, + = right turn
  plow: number;      // 0..1
  tuck: number;      // 0..1
  skid: number;      // 0..1
  fallen: number;    // 0..1 blend
  sitting: number;   // 0..1 blend (on the chair)
  time: number;      // seconds (for idle motion)
  pushing: boolean;
  style?: Persona;
  restraint?: {angle:number; radius:number};
  glance?: number;
  liftPreparation?: number; // preparing knees/hands for an approaching chair
  footGroundY?: number; // snow height relative to the root, used until skis leave the ramp
  footGroundPitch?: number;
  skiContact?: { offset: number; pitch: number }[];
  terrain?: SnowSurface;
  airborne?: boolean;
  /** Weight and step phase when shuffling uphill or along a loading ramp. */
  touring?: { amount: number; stride: number };
  rockX?: number; rockZ?: number; slipping?: number;
  /** 0..1 windmilling arms and kicking legs (whirled around the bull wheel, flung through the air). */
  flail?: number;
  /** False while skis and poles lie scattered in a yard sale. */
  gear?: boolean;
  /** A wave (pole hand up beside the helmet) or a point (arm out toward `yaw`, local, 0 = straight ahead). */
  gesture?: { kind: 'wave' | 'point'; amount: number; yaw?: number; elapsed?: number };
  costumeAction?: { kind: 'hat-tip' | 'hang-star'; amount: number; yaw: number; anchor?: THREE.Vector3; released?: boolean };
}

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);

function solveIK(root: THREE.Vector3, target: THREE.Vector3, l1: number, l2: number, pole: THREE.Vector3, outMid: THREE.Vector3) {
  const d = target.clone().sub(root);
  let dist = d.length();
  dist = Math.min(dist, l1 + l2 - 1e-3);
  const dir = d.normalize();
  const a = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  const poleDir = pole.clone().sub(root);
  poleDir.sub(dir.clone().multiplyScalar(poleDir.dot(dir))).normalize();
  outMid.copy(root).addScaledVector(dir, a).addScaledVector(poleDir, h);
  return outMid;
}

interface SkierCostume {
  headGear: THREE.Group;
  ski: () => THREE.Group;
  pole: () => THREE.Group;
  accessories?: {
    root: THREE.Group;
    pose(dt: number, p: SkierPose, chest: THREE.Vector3, pelvis: THREE.Vector3, hand: THREE.Vector3): void;
  };
}

export class SkierModel {
  readonly root = new THREE.Group();
  private body = new THREE.Group(); // tilted for falls
  readonly human: HumanBody;
  private headGear: THREE.Group;
  private boots = [skiBoot(-1), skiBoot(1)];
  private hats = new Map<Hat, THREE.Group>();
  private skis: THREE.Group[];
  private poles: THREE.Group[];
  private collar;
  private fallSide = 1;
  private lastFallen = 0;
  private lastEdgeSign = 0;
  private plant = 0;      // 0..1 pole plant animation phase
  private lastTime = 0;
  private balance = 0;
  private upperTurn = 0;
  private lastAir = false;
  private landing = 1;
  private recovery = false;
  private lastFootLevel = 0;
  private compression = 0;
  private polesDrive = 0;
  private rhythm = 0;
  private snowContact = new SkiContacts();
  private accessories?: SkierCostume['accessories'];
  private plantSide = 1;  // which pole (+1 right, -1 left)
  private snowFall: { age: number; side: number; spin: number } | null = null;
  private snowThrow: { age: number; yaw: number } | null = null;

  hitBySnowball(seed: number) { this.snowFall = { age: 0, side: seed % 2 ? 1 : -1, spin: .7 + (seed % 7) / 7 }; }
  throwSnowball(yaw: number) { this.snowThrow = { age: 0, yaw }; }
  resetSnowballs() { this.snowFall = this.snowThrow = null; }

  firstPerson(inside: boolean) {
    this.human.firstPerson(inside);
    this.headGear.visible = !inside;
  }

  /** Eye position at the center of the goggle lens, including stance and sidehill lean. */
  eyePosition(out: THREE.Vector3) {
    return this.headGear.localToWorld(out.set(0, .035, -.15));
  }

  constructor(jacket = new THREE.Color('#d33a2c'), lod: 'full' | 'crowd' = 'full', skin = new THREE.Color(1, 1, 1), costume?: SkierCostume) {
    this.human = new HumanBody(jacket, skin, lod);
    this.headGear = costume?.headGear ?? headwear('helmet');
    if (!costume) this.hats.set('helmet', this.headGear);
    const ski = costume?.ski ?? skiWithBindings, pole = costume?.pole ?? skiPole;
    this.skis = [ski(), ski()];
    this.poles = [pole(), pole()];
    this.collar = jacketCollar(jacket);
    this.collar.group.visible = !costume;
    this.root.add(this.body);
    this.body.add(this.human.root, this.headGear, this.collar.group, ...this.boots, ...this.skis, ...this.poles);
    this.accessories = costume?.accessories;
    if (this.accessories) this.body.add(this.accessories.root);
    this.update({ speed: 0, edge: 0, plow: 0, tuck: 0, skid: 0, fallen: 0, sitting: 0, time: 0, pushing: false });
  }

  setJacket(c: THREE.ColorRepresentation, size = 1, hat = 0) { this.human.setJacket(c, size,hat); this.collar.material.color.set(c); }
  dress(look: { jacket: number; skin: number[]; hatColor: number; hat?: Hat; scale?: number }) {
    this.resetSnowballs();
    this.lastAir = false;
    this.balance = this.upperTurn = this.plant = this.compression = this.lastEdgeSign = this.lastFootLevel = 0;
    this.lastFallen = this.polesDrive = 0;
    this.recovery = false;
    this.landing = 1;
    this.lastTime = -1;
    this.setJacket(look.jacket, look.scale, look.hatColor);
    this.human.setSkin(new THREE.Color(look.skin[0], look.skin[1], look.skin[2]));
    const kind = look.hat ?? 'helmet';
    let hat = this.hats.get(kind);
    if (!hat) { hat = headwear(kind); this.hats.set(kind, hat); }
    if (this.headGear !== hat) {
      hat.position.copy(this.headGear.position); hat.quaternion.copy(this.headGear.quaternion);
      this.body.remove(this.headGear); this.headGear = hat; this.body.add(hat);
    }
    tintHeadwear(hat, look.hatColor);
    guestBuild(this.root.scale, look.jacket, look.hatColor, look.scale);
  }

  /** Update joint positions. Local frame: feet at origin, skier faces -z, +x right. */
  update(p: SkierPose) {
    const t = p.time;
    const gear = p.gear !== false && !(this.snowFall && (this.snowFall.age < .8 || p.fallen > .08));
    for (const o of [...this.skis, ...this.poles]) o.visible = gear;
    const sit = p.sitting, tour = (p.touring?.amount ?? 0) * (1 - sit);
    const stride = (p.touring?.stride ?? 0) * Math.PI;
    const step = Math.sin(stride);
    // fall side chosen when a fall starts
    if (p.fallen > 0.01 && this.lastFallen <= 0.01) this.fallSide = p.edge >= 0 ? 1 : -1;
    if (p.fallen <= .001 || p.fallen > this.lastFallen) this.recovery = false;
    else if (p.fallen < this.lastFallen) this.recovery = true;
    this.lastFallen = p.fallen;
    const rise = this.recovery ? Math.sin(Math.PI * p.fallen) : 0;

    // pole plant: when the edges change sign at speed, plant the new inside pole
    const es = Math.abs(p.edge) > 0.12 ? Math.sign(p.edge) : 0;
    if (es !== 0 && es !== this.lastEdgeSign && p.speed > 3 && p.tuck < 0.3 && sit === 0) { this.plant = 1; this.plantSide = es; }
    if (es !== 0) this.lastEdgeSign = es;
    const elapsed = t - this.lastTime;
    const dt = Math.max(0, Math.min(0.1, elapsed)); this.lastTime = t;
    if (this.snowThrow) { this.snowThrow.age += dt; if (this.snowThrow.age > .65) this.snowThrow = null; }
    if (this.snowFall) { this.snowFall.age += dt; if (this.snowFall.age > 1 && p.fallen < .08) this.snowFall = null; }
    this.plant = Math.max(0, this.plant - dt * 2.1);
    // ---- stance parameters ----
    const prepare = (p.liftPreparation ?? 0) * (1 - sit);
    const grounded = (1 - sit) * (1 - p.fallen) * (p.airborne ? 0 : 1) * (1 - tour);
    const turn = THREE.MathUtils.clamp(p.edge, -1, 1) * Math.min(1, p.speed / 4) * grounded;
    // The skis change edges first; body weight crosses smoothly to the new outside ski.
    if (elapsed < 0 || elapsed > .5 || !grounded) this.balance = turn;
    else this.balance += (turn - this.balance) * (1 - Math.exp(-9 * dt));
    const gesture = !p.airborne && !this.snowThrow && !this.snowFall && p.fallen < .1 && sit < .1 ? p.gesture : undefined;
    const sign = gesture && gesture.amount > 0 ? gestureMotion(gesture) : null;
    const style = skiStyle(p.style);
    const intensity = Math.min(1,p.speed/8)*grounded;
    const steady = intensity * (1-p.tuck);
    if (elapsed < 0 || elapsed > .5 || !grounded) this.upperTurn = this.balance;
    else this.upperTurn += (this.balance - this.upperTurn)*(1 - Math.exp(-6*dt));
    if (this.lastAir && !p.airborne && grounded > .9) this.landing = 0;
    this.lastAir = !!p.airborne;
    this.landing = Math.min(1,this.landing + dt / .48);
    const absorb = this.landing < 1 ? Math.sin(Math.PI*this.landing) * (1-this.landing)**2 * .24 : 0;
    const load = Math.abs(this.balance) * (1 - .55 * p.plow);
    const flex = 0.12 + 0.06 * Math.min(1, p.speed / 15) + 0.35 * p.tuck + 0.08 * p.plow + .08 * prepare + (.065 + style*.026)*load + absorb + .11*rise + .026*style*steady;
    const incline = this.balance * (.66+.09*style) * (1 - .35 * p.plow);
    const hipYaw = -this.balance * .07 * (1 - p.plow);
    const chestYaw = this.upperTurn * (.26 + .1 * p.skid + .055*style) * (1 - .8 * p.tuck) * (1 - .75 * p.plow)
      + (sign?.turn ?? 0) - .19*prepare + .18*rise*this.fallSide;
    const wedge = p.plow * (1 - sit);
    const stanceW = 0.14 + 0.2 * wedge + .035 * load - .023*style*steady;
    const bounce = tour * .021 * Math.abs(Math.sin(stride));
    const toe = 0.32 * wedge - 0.20 * tour;

    // feet (ankles) on the skis
    const ankleL = V(-stanceW, 0.12, 0.02);
    const ankleR = V(stanceW, 0.12, 0.02);
    // The flexed inside ski leads slightly while the outside leg supports the turn.
    const lead = this.balance * .085 * (1 - wedge);
    ankleL.z += lead; ankleR.z -= lead;
    ankleL.add(V(-.025 * tour, tour * .11 * Math.max(0, Math.cos(stride)), -.24 * tour * step));
    ankleR.add(V(.025 * tour, tour * .11 * Math.max(0, -Math.cos(stride)), .24 * tour * step));
    // inclination: shift the body toward the turn center
    const contact = p.skiContact ?? (p.terrain && sit === 0 && !p.airborne && p.fallen < .1
      ? this.snowContact.sample(this.root, [ankleL, ankleR], [-toe, toe], p.terrain) : undefined);
    const contactOnSnow = contact && sit === 0 && !p.airborne && p.fallen < .1;
    if (contactOnSnow) { ankleL.y += contact[0].offset; ankleR.y += contact[1].offset; }
    const lateral = Math.sin(incline) * 0.63;
    let pelvisH = 0.98 - flex * 0.9 + bounce;
    const level = contactOnSnow ? (contact[0].offset+contact[1].offset)*.5 : 0;
    // Let the boots follow every bump while the pelvis absorbs the fast component.
    const heightStep = elapsed > 0 && elapsed < .15 ? level-this.lastFootLevel : 0;
    this.lastFootLevel = level;
    this.compression = contactOnSnow ? THREE.MathUtils.clamp(
      this.compression*Math.exp(-dt*9)+heightStep*.6*intensity, -.048,.075) : 0;
    pelvisH += level*.70 - this.compression;
    let pelvis = V(lateral, pelvisH, 0.06 + flex * 0.25);
    // chest leans forward with tuck
    const lean = .25 + .75*p.tuck + .15*flex + .063*style*steady +
      .19*rise + absorb*.85 - .085*(1-Math.min(1,p.speed/2))*(1-sit);
    // Hip angulation keeps the upper body quieter and more upright than the legs.
    let chest = pelvis.clone().add(V(-Math.sin(incline) * .12, Math.cos(lean) * 0.5, -Math.sin(lean) * 0.5).applyAxisAngle(UP, chestYaw));
    const atRest = (1 - Math.min(1, p.speed / 3)) * (1 - p.fallen) * (1 - tour);
    const breath = Math.sin(t * 1.55) * atRest;
    chest.y += breath * .005;
    const idle = atRest * (1-sit) * (1-prepare);
    pelvis.x += idle*(.018*Math.sin(t*.78)+.007*Math.sin(t*1.37));
    chest.x += .58*pelvis.x*idle + (this.upperTurn-this.balance)*.062;
    chest.z += .026*rise;

    // The carrier's own animation clock leads the glove, including at fast ride speeds.
    const bar = p.restraint;
    const reachBar = bar ? sit * (1-THREE.MathUtils.smoothstep(bar.angle,1.04,1.53)) *
      (1-THREE.MathUtils.smoothstep((p.slipping ?? 0),.04,.4)) : 0;
    if (sit > 0) {
      // sitting on the chair: hips back on the seat, thighs horizontal, legs hanging
      const sp = V(0, 0.54, 0.25), sc = V((p.rockX ?? 0) * .19, 1.07 + breath * .005 - (p.slipping ?? 0) * .24, .33 - (p.rockZ ?? 0) * .2);
      sc.z -= reachBar*.145;
      sc.y -= reachBar*.024;
      pelvis = pelvis.lerp(sp, sit); chest = chest.lerp(sc, sit);
      const footY = Math.max(-.05, (p.footGroundY ?? -Infinity) + .145);
      ankleL.lerp(V(-0.14, footY, -0.2), sit); ankleR.lerp(V(0.14, footY, -0.2), sit);
      pelvisH = pelvis.y;
      const free = sit * THREE.MathUtils.smoothstep(-(p.footGroundY ?? -1), .22,.8);
      const rock = .029 * free * (Math.sin(t*2.3) + .42 * Math.sin(t*1.42));
      ankleL.z += rock; ankleR.z += .013*free*Math.sin(t*1.56-.67);
      chest.x += free*.014*Math.sin(t*.85);
    }
    if (p.airborne) {
      ankleL.add(V(-.1, .12, -.12)); ankleR.add(V(.13, .2, .1));
    }
    const flail = p.flail ?? 0;
    if (flail > 0) { ankleL.add(V(-.08, .22 * Math.sin(t * 15) * flail, .1 * flail)); ankleR.add(V(.08, .22 * Math.sin(t * 15 + 2.4) * flail, -.1 * flail)); }
    const neck = chest.clone().add(V(0, 0.12, -0.03));
    const head = neck.clone().add(V(0, 0.10, -0.01 - 0.04 * p.tuck));

    // hips and legs (2-bone IK with knees pointing forward)
    const hipL = pelvis.clone().add(V(-0.1, -0.02 + this.balance * .03, 0).applyAxisAngle(UP, hipYaw));
    const hipR = pelvis.clone().add(V(0.1, -0.02 - this.balance * .03, 0).applyAxisAngle(UP, hipYaw));
    // Absorb a dip with the knees instead of stretching the outside leg beyond its length.
    if (grounded > .99) {
      let lower = 0;
      for (const [hip, ankle] of [[hipL, ankleL], [hipR, ankleR]]) {
        const horizontal2 = (hip.x - ankle.x) ** 2 + (hip.z - ankle.z) ** 2;
        lower = Math.max(lower, hip.y - ankle.y - Math.sqrt(Math.max(0, .905 ** 2 - horizontal2)));
      }
      for (const point of [pelvis, chest, neck, head, hipL, hipR]) point.y -= lower;
    }
    const kneeL = new THREE.Vector3(), kneeR = new THREE.Vector3();
    const poleFwd = (hip: THREE.Vector3, x: number) => hip.clone().add(V(x + this.balance * .2, 0, -1.2));
    solveIK(hipL, ankleL, 0.46, 0.46, poleFwd(hipL, wedge * 0.25), kneeL);
    solveIK(hipR, ankleR, 0.46, 0.46, poleFwd(hipR, -wedge * 0.25), kneeR);

    // arms: hands forward and wide; tuck brings them in front of the face; pushing swings them
    this.polesDrive += (Number(p.pushing && !sit)-this.polesDrive)*(1-Math.exp(-10*dt));
    this.rhythm += dt*(4.7 + Math.min(2,p.speed*.47));
    const push = this.polesDrive*Math.sin(this.rhythm);
    const shL = chest.clone().add(V(-0.19, 0.06, 0).applyAxisAngle(UP, chestYaw)), shR = chest.clone().add(V(0.19, 0.06, 0).applyAxisAngle(UP, chestYaw));
    let handL = chest.clone().add(V(-0.32, -0.28, -0.32 + push * 0.2).applyAxisAngle(UP, chestYaw));
    let handR = chest.clone().add(V(0.32, -0.28, -0.32 + push * 0.2).applyAxisAngle(UP, chestYaw));
    const advance = (1-p.tuck)*(1-sit)*(1-tour)*(1-p.fallen);
    const swing = (turn-this.upperTurn)*.095 + Math.sin(this.plant*Math.PI)*this.plantSide*.08*steady;
    for (const side of [-1,1]) {
      const hand = side < 0 ? handL : handR;
      hand.z += advance * (-.092 - side*swing + .066*idle + .024*Math.sin(t*.82+side)*idle);
      hand.y += advance * (.065*steady - .082*idle + .065*side*this.balance + .055*Math.cos(this.rhythm)*this.polesDrive);
      hand.x += side*(.032*prepare-.04*style*steady);
      hand.y -= .13*rise;
    }
    handL.z += tour * .31 * step; handR.z -= tour * .31 * step;
    handL.y += tour * .07 * step; handR.y -= tour * .07 * step;
    if (p.tuck > 0) {
      handL.lerp(head.clone().add(V(-0.12, -0.2, -0.3)), p.tuck);
      handR.lerp(head.clone().add(V(0.12, -0.2, -0.3)), p.tuck);
    }
    if (sit > 0) {
      handL.lerp(V(-.215,.71,-.1),sit);
      handR.lerp(V(.21,.71,-.1),sit);
      if (bar && reachBar > 0) {
        const ca = Math.cos(bar.angle), sa = Math.sin(bar.angle);
        // Hinge in rider space, plus the glove-to-grip offset used by holdPole.
        handR.lerp(V(.145,.925-.04*ca+bar.radius*sa+.056,.49-.04*sa-bar.radius*ca+.022),reachBar);
      }
    }
    if (p.airborne) { handL = chest.clone().add(V(-.5, -.08, -.15)); handR = chest.clone().add(V(.48, .12, -.24)); }
    if (flail > 0) {
      // windmilling: each hand circles beside the shoulders, out of phase
      handL.lerp(chest.clone().add(V(-.42, .22 + .38 * Math.sin(t * 13), -.1 + .38 * Math.cos(t * 13))), flail);
      handR.lerp(chest.clone().add(V(.42, .22 + .38 * Math.sin(t * 13 + 2.2), -.1 + .38 * Math.cos(t * 13 + 2.2))), flail);
    }
    if (sign && gesture) {
      shR.y += sign.lift;
      gestureWrist(handR,shR,sign,gesture.amount);
      handL.z += .10*gesture.amount;
    }
    if (this.snowThrow && !this.snowFall && sit < .1) {
      const u = this.snowThrow.age / .65, reach = Math.sin(Math.min(1, u * 3) * Math.PI * .7);
      const dir = V(-Math.sin(this.snowThrow.yaw), .16, -Math.cos(this.snowThrow.yaw));
      handR.lerp(shR.clone().addScaledVector(dir, .57).add(V(0, .12 * (1 - u), .18 * (1 - u))), reach);
    }
    if (this.snowFall && this.snowFall.age < 1.25) {
      const u = this.snowFall.age, k = Math.sin(Math.min(1, u / .18) * Math.PI / 2) * Math.max(0, 1 - u / 1.25);
      handL.lerp(chest.clone().add(V(-.55, .18 + .22 * Math.sin(u * 19), -.15)), k);
      handR.lerp(chest.clone().add(V(.55, .2 + .22 * Math.cos(u * 17), .1)), k);
    }
    const action = p.costumeAction;
    const tip = action?.kind === 'hat-tip' ? action.amount : 0;
    const glance = atRest * (.073*Math.sin(t*.53) + .045*Math.sin(t*.91)) * (1+sit)
      + .21*sit*Math.sin(t*.49) - .67*prepare + (p.glance ?? 0) + (sign?.gaze ?? 0);
    const headTilt = new THREE.Euler(-.084 + .3*p.tuck + .15*tip + breath*.008 - .085*rise + .07*absorb,
      action ? THREE.MathUtils.clamp(action.yaw, -.85, .85) * action.amount : THREE.MathUtils.clamp(chestYaw*.32 - .20*turn + glance,-1.18,1.18),
      -incline * .2 + tip * .14);
    if (action) {
      const reach = action.kind === 'hat-tip'
        ? head.clone().add(V(.132, .146, -.056).applyEuler(headTilt))
        : action.anchor?.clone().add(V(.025, -.021, .063));
      if (reach) handR.lerp(reach.sub(shR).clampLength(0, .568).add(shR), action.amount);
    }
    const elL = new THREE.Vector3(), elR = new THREE.Vector3();
    handL.sub(shL).clampLength(.056,.578).add(shL);
    handR.sub(shR).clampLength(.056,.578).add(shR);
    solveIK(shL, handL, 0.3, 0.28, shL.clone().add(V(-0.4, -0.4, 0.4)), elL);
    solveIK(shR, handR, 0.3, 0.28, shR.clone().add(V(0.4, -0.4, 0.4)), elR);

    this.human.expressionAt(t,0,gesture?.kind === 'wave' ? gesture.amount : 0,headTilt);
    this.human.pose({ pelvis, chest, neck, head, hipL, hipR, kneeL, kneeR, ankleL, ankleR,
      shoulderL: shL, shoulderR: shR, elbowL: elL, elbowR: elR, handL, handR },
      headTilt, undefined, { pelvis: hipYaw, chest: chestYaw }, false, gesture, sign?.roll);
    this.headGear.position.copy(head);
    this.headGear.rotation.copy(headTilt);
    this.accessories?.pose(dt, p, chest, pelvis, handR);
    this.collar.group.position.copy(neck);
    this.collar.group.rotation.x = -lean * 0.35;
    this.collar.group.rotation.y = chestYaw;
    this.boots[0].position.copy(ankleL);
    this.boots[1].position.copy(ankleR);

    // skis: edged with inclination, toes in for the wedge
    const edgeTilt = -turn * .66 * (1 - .35 * p.plow);
    const sk = this.skis;
    sk[0].position.set(ankleL.x, ankleL.y - 0.13, ankleL.z - 0.05);
    sk[1].position.set(ankleR.x, ankleR.y - 0.13, ankleR.z - 0.05);
    sk[0].rotation.set(0, -toe, edgeTilt + wedge * 0.18, 'YXZ');
    sk[1].rotation.set(0, toe, edgeTilt - wedge * 0.18, 'YXZ');
    sk[0].rotation.x -= tour * .17 * Math.max(0, Math.cos(stride));
    sk[1].rotation.x -= tour * .17 * Math.max(0, -Math.cos(stride));
    if (contactOnSnow) {
      sk.forEach((ski, i) => { ski.rotation.x += contact[i].pitch; });
    }
    if (sit > 0 || p.footGroundY !== undefined) {
      const clearance = Math.max(0, -.18 - (p.footGroundY ?? -Infinity));
      const hanging = Math.min(1, clearance / .3);
      for (const s of sk) s.rotation.x = (p.footGroundPitch ?? 0) * (1 - hanging) + .35 * sit * hanging;
    }
    this.boots[0].rotation.copy(sk[0].rotation);
    this.boots[1].rotation.copy(sk[1].rotation);

    // poles from hands angled back
    const placePole = (pole: THREE.Group, hand: THREE.Vector3, side: number) => {
      const tipPos = hand.clone().add(V(side * 0.12, -1.05, 0.55 + 0.3 * p.tuck));
      if (this.plant > 0 && side === this.plantSide) {
        // swing the tip forward and down beside the ski tip, then let it trail
        const k = Math.sin(this.plant * Math.PI);
        tipPos.lerp(hand.clone().add(V(side * 0.25, -1.0, -0.45)), k);
      }
      if (p.tuck > 0.3) tipPos.lerp(hand.clone().add(V(side * 0.1, -0.35, 1.0)), p.tuck);
      if (p.pushing) tipPos.z += push * side * 0.25 * (1 - tour);
      tipPos.z += tour * (-.43 + .35 * step * side);
      // Carry poles forward and clear of the snow during pickup and sitting.
      const carry = Math.min(1, Math.max(sit * 2, prepare));
      tipPos.lerp(hand.clone().add(V(side * .08, .2, -1.15)), carry);
      if (side > 0 && reachBar) tipPos.lerp(hand.clone().add(V(.07,-.5,-1.04)),reachBar);
      if (side > 0 && gesture) {
        // Wrist strap keeps the pole suspended through a greeting.
        tipPos.lerp(hand.clone().add(V(.06-(sign?.roll ?? 0)*.36,-1.1,.08)),gesture.amount);
      }
      if (side > 0 && action) tipPos.lerp(hand.clone().add(V(.14, -1.13, .17)), action.amount);
      holdPole(pole, hand, tipPos);
    };
    placePole(this.poles[0], handL, -1);
    placePole(this.poles[1], handR, 1);

    // ---- fall: tip the whole body onto its side ----
    const f = p.airborne ? 0 : THREE.MathUtils.smoothstep(p.fallen,0,1);
    this.body.rotation.order = 'YXZ';
    this.body.rotation.set(-.25*f-.18*rise,.13*rise*this.fallSide,this.fallSide*f*1.35);
    this.body.position.set(this.fallSide * f * 0.35, f * 0.12, 0);
    if (this.snowFall && !this.recovery) {
      const { age, side, spin } = this.snowFall, topple = Math.min(1, age / .3);
      const tumble = Math.min(1, p.speed / 7) * Math.exp(-age * 1.7);
      this.body.rotation.set(-.25 * topple + Math.sin(age * 10 * spin) * tumble * .75,
        Math.sin(age * 7) * tumble * .3, side * (topple * 1.35 + Math.sin(age * 12 * spin) * tumble * .8));
      this.body.position.set(side * topple * .3, .1 + Math.abs(Math.sin(age * 12)) * tumble * .16, 0);
    }
  }
}
