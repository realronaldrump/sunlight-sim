// A person on foot at the resort: the same anatomical CC0 human as the skiers, in ski boots, carrying
// skis on the shoulder and poles in the other hand, or seated at a table. Poses are procedural
// two-bone IK like the skier: a short, stiff-ankled ski-boot gait, idle weight shifts and sitting.
import * as THREE from 'three/webgpu';
import { gait, gestureMotion, gestureWrist, conversation, type Gesture } from '../skier/actorMotion';
import { HumanBody } from '../skier/humanBody';
import { holdPole, skiBoot, skiWithBindings, skiPole, jacketCollar } from '../skier/skiEquipment';
import type { CrowdGear } from './crowdGear';
import { headwear, type Hat } from '../skier/headwear';
import { guestBuild } from '../skier/winterClothing';

export interface PedestrianPose {
  mode: 'walk' | 'stand' | 'sit';
  stride: number;    // gait phase in steps (WalkState.stride)
  speed: number;     // m/s
  time: number;      // s, for idle motion
  floor?: (x: number,z: number) => number;
  seat?: number;     // seat height above the feet, when sitting
  carry?: boolean;   // skis on the shoulder and poles in hand
  skis?: 'shoulder' | 'feet' | 'planted' | 'none'; // overrides `carry`: on the feet in a lift line, planted beside a group
  handsOnTable?: number; // table height above the feet, when seated at one
  lookYaw?: number;  // head turn, rad
  /** Right arm: wave beside the head, point toward `yaw` (local, 0 = ahead), or a lift operator's raised-arm signal. */
  gesture?: Gesture;
  conversation?: { seconds: number; role: number };
  checkChair?: number;
  goggles?: number;
}

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const resting = gait(0);
const UP = V(0, 1, 0);
const BOARD_PALM = V(0.035, -0.012, -0.085);
const BOARD_EDGE = V(0.031, -0.004, -0.111);

function solveIK(root: THREE.Vector3, target: THREE.Vector3, l1: number, l2: number, pole: THREE.Vector3, out: THREE.Vector3) {
  const d = target.clone().sub(root);
  const dist = Math.min(d.length(), l1 + l2 - 1e-3);
  const dir = d.normalize();
  const a = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  const pd = pole.clone().sub(root); pd.sub(dir.clone().multiplyScalar(pd.dot(dir))).normalize();
  return out.copy(root).addScaledVector(dir, a).addScaledVector(pd, h);
}

export interface Appearance { jacket: THREE.Color; skin?: THREE.Color; hat?: Hat; scale?: number; hatColor?: THREE.Color; instancedGear?: boolean; lod?: 'full' | 'crowd' }
export interface SignWalkerOutfit { head: THREE.Group; boot: () => THREE.Group; board: THREE.Group }

export class PedestrianModel {
  readonly root = new THREE.Group();
  readonly human: HumanBody;
  private head: THREE.Group;
  private boots: THREE.Group[];
  private skis: THREE.Group[];
  private poles: THREE.Group[];
  private collar;
  private collarAnchor: THREE.Group;
  private lastTime = NaN;
  private gaze = 0;
  private locomotion = 0;
  private stool = 0;
  private stoolHeight = .45;
  private lastTable?: number;
  private stand = Math.random() * 10;
  carrying = true;

  constructor(readonly look: Appearance, private readonly outfit?: SignWalkerOutfit) {
    this.human = new HumanBody(look.jacket, look.skin ?? new THREE.Color(1, 1, 1), look.lod ?? 'full', look.scale);
    if (look.hatColor) this.human.setJacket(look.jacket, look.scale, look.hatColor.getHex());
    this.collar = outfit || look.instancedGear ? null : jacketCollar(look.jacket);
    this.collarAnchor = this.collar?.group ?? new THREE.Group();
    if (look.hatColor && !outfit) guestBuild(this.root.scale, look.jacket.getHex(), look.hatColor.getHex(), look.scale);
    // Crowd members keep empty anchors; CrowdGear draws their gear instanced at these transforms.
    const anchor = (make: () => THREE.Group) => look.instancedGear || outfit ? new THREE.Group() : make();
    this.head = outfit?.head ?? anchor(() => headwear(look.hat ?? 'helmet', look.hatColor));
    this.boots = outfit ? [outfit.boot(), outfit.boot()] : [anchor(() => skiBoot(-1)), anchor(() => skiBoot(1))];
    this.skis = [anchor(skiWithBindings), anchor(skiWithBindings)];
    this.poles = [anchor(skiPole), anchor(skiPole)];
    this.root.add(this.human.root, this.head, ...this.boots, ...this.skis, ...this.poles);
    if (!outfit) this.root.add(this.collarAnchor);
    if (outfit) this.root.add(outfit.board);
    this.root.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
    this.update({ mode: 'stand', stride: 0, speed: 0, time: 0, carry: true });
  }

  setJacket(c: THREE.ColorRepresentation) { this.look.jacket.set(c); this.human.setJacket(c); this.collar?.material.color.set(c); }

  /** Draw this person's gear through the shared crowd instancer (call after update()). */
  pushGear(gear: CrowdGear, detail: boolean) {
    // The anchors are direct children. Updating the skeleton here repeats the renderer's skinning setup.
    this.root.updateWorldMatrix(true, false);
    for (const o of [this.head, ...this.boots, this.collarAnchor, ...this.skis, ...this.poles]) o.updateMatrixWorld();
    gear.push(this.look.hat ?? 'helmet', this.head.matrixWorld, detail, this.look.hatColor);
    gear.push('leftBoot', this.boots[0].matrixWorld, detail);
    gear.push('rightBoot', this.boots[1].matrixWorld, detail);
    if (detail) gear.push('collar', this.collarAnchor.matrixWorld, true, this.look.jacket);
    if (this.carrying) {
      for (const ski of this.skis) gear.push('ski', ski.matrixWorld, detail);
      for (const pole of this.poles) gear.push('pole', pole.matrixWorld, detail);
    }
  }

  firstPerson(inside: boolean) {
    this.head.visible = !inside;
    this.human.firstPerson(inside);
  }

  eyePosition(out: THREE.Vector3) {
    return this.head.localToWorld(out.set(0,.034,-.148));
  }

  /** Local frame: feet at the origin, facing -z, +x to the right. */
  update(p: PedestrianPose) {
    const t = p.time + this.stand;
    const elapsed = p.time - this.lastTime;
    const ease = elapsed >= 0 && elapsed < .7 ? 1-Math.exp(-12*elapsed) : 1;
    this.locomotion += ((p.mode === 'walk' ? Math.min(1,p.speed/.62) : 0)-this.locomotion)*ease;
    const movement = this.locomotion > .001 ? gait(p.stride) : resting;
    const gesture = !this.outfit ? p.gesture : undefined;
    const sign = gesture && gesture.amount > 0 ? gestureMotion(gesture) : undefined;
    const talk = p.conversation ? conversation(p.conversation.seconds,p.conversation.role) : undefined;
    const check = p.checkChair ?? 0;
    const adjust = !gesture && !this.outfit ? (p.goggles ?? 0) : 0;
    const skiMode = this.outfit ? 'none' : p.skis ?? ((p.carry ?? true) ? 'shoulder' : 'none');
    const carry = skiMode === 'shoulder';
    const onSkis = skiMode === 'feet';
    let pelvis: THREE.Vector3, chest: THREE.Vector3, ankleL: THREE.Vector3, ankleR: THREE.Vector3;
    let handL: THREE.Vector3, handR: THREE.Vector3;
    let liftL = 0, liftR = 0, footPitchL = 0, footPitchR = 0;
    const kneePole = V(0, 0.3, -1.2);
    if (p.mode === 'sit') {
      this.stoolHeight = (p.seat ?? .45)/this.root.scale.y;
      this.lastTable = p.handsOnTable;
    }
    const seated = p.mode === 'sit';
    this.stool = elapsed >= 0 && elapsed < .7 ? THREE.MathUtils.clamp(this.stool + (seated ? 1 : -1)*elapsed/.56,0,1) : Number(seated);
    const settle = THREE.MathUtils.smoothstep(this.stool,0,1);
    if (settle > 0) {
      const seat = this.stoolHeight;
      pelvis = V(0, seat + 0.1, 0.06);
      chest = pelvis.clone().add(V(0, 0.48, -0.06));
      ankleL = V(-0.13, 0.12, -0.42); ankleR = V(0.13, 0.12, -0.4);
      const table = this.lastTable === undefined ? undefined : this.lastTable / this.root.scale.y;
      const breathe = Math.sin(t * 1.3) * 0.01;
      handL = table ? V(-0.2, table + 0.04, -0.36 + breathe) : V(-0.16, seat + 0.18, -0.22);
      handR = table ? V(0.2, table + 0.04 + Math.max(0, Math.sin(t * 0.7)) * 0.12, -0.38) : V(0.16, seat + 0.18, -0.22);
      // Hips hinge and hands brace before settling onto the bench.
      const bend = Math.sin(settle*Math.PI);
      pelvis.lerp(V(0,.969,.018),1-settle); pelvis.z += .055*bend;
      chest.lerp(V(0,1.45,-.04),1-settle); chest.z -= .15*bend;
      ankleL.z *= settle; ankleR.z *= settle;
      handL.lerp(V(-.26,.96,-.13),1-settle);
      handR.lerp(V(.26,.96,-.13),1-settle);
    } else {
      const walking = this.locomotion;
      const run = Math.max(0, Math.min(1, (p.speed - 1.4) / 0.9));
      const theta = Math.PI * p.stride; // a full gait cycle is two steps
      const S = .31 * walking / this.root.scale.z; // half stride (ski boots shorten the step)
      const sway = (onSkis ? Math.sin(theta)*.021 : -.035*movement.roll) * walking;
      const idle = (1 - walking) * (.018*Math.sin(t*.62) + .014*Math.sin(t*.37) + .024*(talk?.shift ?? 0));
      ankleL = V(onSkis ? -0.13 : -0.11, 0.115, -S * (onSkis ? .4*Math.sin(theta) : movement.left.forward));
      ankleR = V(onSkis ? 0.13 : 0.11, 0.115, -S * (onSkis ? -.4*Math.sin(theta) : movement.right.forward));
      liftL = movement.left.lift * (.084 + .048*run) * walking;
      liftR = movement.right.lift * (.084 + .048*run) * walking;
      if (onSkis) { liftL = 0; liftR = 0; } // skis glide; boots stay clicked in
      ankleL.y += liftL; ankleR.y += liftR;
      // stiff boots: the sole rolls from heel to toe rather than flexing at the ankle
      footPitchL = onSkis ? 0 : movement.left.pitch*walking;
      footPitchR = onSkis ? 0 : movement.right.pitch*walking;
      const bob = (onSkis ? .008*Math.cos(2*theta) : .022*movement.rise)*walking;
      pelvis = V(sway + idle, 0.96 - 0.031 * walking - 0.034 * run + bob - .072*check, 0.03);
      chest = pelvis.clone().add(V(sway * 0.4, 0.49, -0.05 - 0.06 * run - 0.03 * walking));
      // free arm swings opposite the leg; the carrying hand stays on the skis
      const swing = (.167 + .1*run)*walking;
      handL = chest.clone().add(V(-.273, -.49+.068*run, -.05-movement.leftArm*swing));
      handR = carry ? chest.clone().add(V(0.2, -0.05, -0.32)) : chest.clone().add(V(.273, -.49+.068*run, -.05-movement.rightArm*swing));
      if (onSkis) { // hands forward on the pole grips, pushing gently when shuffling forward
        const push = Math.sin(theta) * 0.12 * walking;
        handL = chest.clone().add(V(-0.3, -0.42, -0.22 + push)); handR = chest.clone().add(V(0.3, -0.42, -0.22 + push));
        pelvis.y -= 0.05; pelvis.z += 0.04;
      }
    }
    if (p.floor && !seated) {
      const root = this.root, h = root.rotation.y;
      for (const ankle of [ankleL, ankleR]) {
        const x = ankle.x*root.scale.x, z = ankle.z*root.scale.z;
        const ground = p.floor(root.position.x+x*Math.cos(h)+z*Math.sin(h),root.position.z-x*Math.sin(h)+z*Math.cos(h));
        if (Number.isFinite(ground)) ankle.y += THREE.MathUtils.clamp((ground-root.position.y)/root.scale.y,-.15,.19);
      }
    }
    if (this.outfit) {
      const sway = Math.sin(Math.PI * p.stride) * Math.min(p.speed, 1);
      handR = chest.clone().add(V(0.42, -0.32 + sway * 0.012, -0.21 + sway * 0.015));
      // The board's origin is where its bottom edge meets the raised right palm.
      this.outfit.board.position.copy(handR).add(BOARD_EDGE);
      this.outfit.board.rotation.set(-0.05, -0.29, 0.18 + sway * 0.04);
    }
    const stepTurn = (p.mode === 'walk' && !onSkis ? .124*movement.yaw*Math.min(1,p.speed/.8) : 0)
      + (sign?.turn ?? 0) + (talk?.turn ?? 0)*.19 + .27*check;
    if (talk) {
      chest.z -= .033*talk.lean;
      chest.x += .018*talk.shift;
      if (!carry && !onSkis) {
        const h = p.mode === 'sit' ? .15 : .33;
        handL.add(V(.095*talk.leftSweep, h*talk.left, -.20*talk.left));
        handR.add(V(.095*talk.rightSweep, h*talk.right, -.20*talk.right));
      }
    }
    chest.y += .005 * Math.sin(t * 1.53);
    const neck = chest.clone().add(V(0, 0.12, -0.02));
    const head = neck.clone().add(V(0, 0.1, -0.015));
    const hipL = pelvis.clone().add(V(-0.1, -0.02, 0)), hipR = pelvis.clone().add(V(0.1, -0.02, 0));
    const kneeL = new THREE.Vector3(), kneeR = new THREE.Vector3();
    const leg = .43 + .03*Math.max(settle,Number(onSkis),this.locomotion*.55);
    solveIK(hipL, ankleL, leg, leg, hipL.clone().add(kneePole), kneeL);
    solveIK(hipR, ankleR, leg, leg, hipR.clone().add(kneePole), kneeR);
    const shL = chest.clone().add(V(-0.19, 0.06, 0).applyAxisAngle(UP, stepTurn)), shR = chest.clone().add(V(0.19, 0.06, 0).applyAxisAngle(UP, stepTurn));
    if (adjust) {
      handR.lerp(head.clone().add(V(.104,.012,-.18)),adjust);
      shR.y += .04*adjust;
    }
    if (sign && gesture) {
      shR.y += sign.lift;
      gestureWrist(handR,shR,sign,gesture.amount);
    }
    handL.sub(shL).clampLength(.056,.578).add(shL);
    if (!this.outfit) handR.sub(shR).clampLength(.056,.578).add(shR);
    const elL = new THREE.Vector3(), elR = new THREE.Vector3();
    solveIK(shL, handL, 0.3, 0.28, shL.clone().add(V(-0.3, -0.5, 0.4)), elL);
    solveIK(shR, handR, 0.3, 0.28, shR.clone().add(V(0.35, -0.5, 0.3)), elR);
    const targetGaze = THREE.MathUtils.clamp((p.lookYaw ?? Math.sin(t*.34)*(p.mode === 'walk' ? .09 : .28))
      + (sign?.gaze ?? 0) + .93*check, -1.25,1.25);
    this.gaze += (targetGaze - this.gaze) * (elapsed >= 0 && elapsed < 1 ? 1 - Math.exp(-6 * elapsed) : 1);
    this.lastTime = p.time;
    const look = new THREE.Euler(-.06 + (p.mode === 'sit' ? .10 : 0) + .014*Math.sin(t*.83) - .111*(talk?.nod ?? 0) - adjust*.08, this.gaze, stepTurn * .14, 'YXZ');
    const speaking = talk ? Math.max(talk.left,talk.right)*.86 : 0;
    this.human.expressionAt(t, speaking, gesture?.kind === 'wave' ? gesture.amount : speaking*.42, look);
    this.human.pose({ pelvis, chest, neck, head, hipL, hipR, kneeL, kneeR, ankleL, ankleR,
      shoulderL: shL, shoulderR: shR, elbowL: elL, elbowR: elR, handL, handR }, look,
      this.outfit ? BOARD_PALM : undefined, { pelvis: -stepTurn * .35, chest: stepTurn },
      p.mode === 'sit' || skiMode === 'none' || skiMode === 'planted',gesture,sign?.roll);
    this.head.position.copy(head); this.head.rotation.copy(look);
    this.collarAnchor.position.copy(neck); this.collarAnchor.rotation.set(-.05, stepTurn, 0);
    this.boots[0].position.copy(ankleL); this.boots[1].position.copy(ankleR);
    this.boots[0].rotation.set(footPitchL, 0, 0); this.boots[1].rotation.set(footPitchR, 0, 0);

    this.carrying = skiMode !== 'none' && p.mode !== 'sit';
    for (const s of this.skis) s.visible = this.carrying;
    for (const s of this.poles) s.visible = this.carrying;
    if (onSkis && p.mode !== 'sit') {
      // clicked in: skis under the boots, pole baskets planted beside the ski tips
      const ankles = [ankleL, ankleR];
      for (let i = 0; i < 2; i++) { this.skis[i].position.set(ankles[i].x, ankles[i].y - 0.13, ankles[i].z - 0.05); this.skis[i].rotation.set(0, 0, 0); }
      for (let i = 0; i < 2; i++) {
        const hand = i === 0 ? handL : handR, side = i === 0 ? -1 : 1;
        const tip = V(side * 0.42, 0.02, hand.z + 0.1);
        holdPole(this.poles[i], hand, tip);
      }
    } else if (skiMode === 'planted' && p.mode !== 'sit') {
      // skis standing tail-down in the snow at the person's right side, poles leaning against them
      for (let i = 0; i < 2; i++) { this.skis[i].position.set(0.45 + i * 0.05, 0.76, -0.08 + i * 0.02); this.skis[i].rotation.set(Math.PI / 2 - 0.06, 0, i === 0 ? 0.03 : -0.03); }
      for (let i = 0; i < 2; i++) {
        const top = V(0.48 + i * 0.03, 1.25, -0.02), tip = V(0.62 + i * 0.1, 0.0, 0.25 - i * 0.12);
        const d = tip.clone().sub(top);
        this.poles[i].position.copy(top).addScaledVector(d, 0.5);
        this.poles[i].quaternion.setFromUnitVectors(UP, d.normalize());
      }
    } else if (carry && p.mode !== 'sit') {
      // both skis base to base on the right shoulder, bindings just behind it, tips forward and low
      const shoulder = shR.clone().add(V(0.02, 0.06, 0));
      for (let i = 0; i < 2; i++) {
        const s = this.skis[i];
        // on edge (roll 90 degrees) so the bases face each other across x, then pitched tips-down
        s.position.copy(shoulder).add(V(i === 0 ? 0.022 : -0.022, 0.0, 0.05));
        s.rotation.set(-0.42, 0, i === 0 ? Math.PI / 2 : -Math.PI / 2, 'XYZ');
      }
      // poles in the left hand, tips trailing slightly behind
      for (let i = 0; i < 2; i++) {
        const tip = handL.clone().add(V(-0.05 - i * 0.04, -0.98, 0.32 + i * 0.05));
        holdPole(this.poles[i], handL, tip, (i - .5) * .021);
      }
    }
  }
}
