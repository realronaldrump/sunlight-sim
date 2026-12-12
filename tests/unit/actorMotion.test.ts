import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import * as THREE from 'three/webgpu';
import { gait, conversation, playerGesture, gestureMotion } from '../../client/src/skier/actorMotion';
import { SkierModel } from '../../client/src/skier/skierModel';
import { PedestrianModel } from '../../client/src/world/pedestrian';
import { prepareHumanAsset } from '../../client/src/skier/humanBody';
import { GuestTraffic, skierProfile } from '../../shared/guestTraffic';
import { createSkier } from '../../shared/skiPhysics';

const read = (suffix: string) =>
  JSON.parse(gunzipSync(readFileSync('client/public/models/skier-human' + suffix + '.json.gz')).toString());
beforeAll(() => prepareHumanAsset(read('')));
const pose = { speed: 0, edge: 0, tuck: 0, plow: 0, skid: 0, fallen: 0, sitting: 0, time: 0, pushing: false };
const joint = (m: SkierModel | PedestrianModel, name: string) =>
  m.human.mesh.skeleton.bones.find((b) => b.name === name)!.position.clone();

describe('captured and procedural performance', () => {
  it('keeps the stance boot planted, alternates the support and closes both loops', () => {
    for (let i = 0; i <= 20; i++) {
      const p = i / 20,
        stance = gait(0.5 + p).left;
      expect(stance.forward * 0.31 + p * 0.62).toBeCloseTo(0.31, 6);
      expect(stance.lift).toBeCloseTo(0, 6);
      expect(gait(0.5 + p).right.lift).toBeCloseTo(gait(2.5 + p).right.lift, 6);
    }
    expect(gait(1).right.lift).toBeGreaterThan(0.5);
    expect(gait(0).left.lift).toBeGreaterThan(0.5);
    expect(conversation(0, 0)).toEqual(conversation(16, 0));
    expect(conversation(4, 0)).not.toEqual(conversation(4, 1));
    for (const x of Object.values(conversation(15.999, 0))) expect(Math.abs(x)).toBeLessThan(0.001);
  });
  it('raises an open palm, swings through multiple arcs, and releases smoothly on both rigs', () => {
    for (const model of [new SkierModel(), new PedestrianModel({ jacket: new THREE.Color(0x184062) })]) {
      const xs: number[] = [];
      let prev: THREE.Vector3 | undefined;
      for (let i = 0; i <= 156; i++) {
        const time = i / 60,
          gesture = playerGesture('wave', time, 0);
        if (model instanceof SkierModel) model.update({ ...pose, time, gesture });
        else model.update({ mode: 'stand', time, stride: 0, speed: 0, skis: 'none', gesture });
        const wrist = joint(model, 'hand_r'),
          finger = joint(model, 'middle_03_r');
        if (prev) expect(wrist.distanceTo(prev)).toBeLessThan(0.085);
        if (time > 0.5 && time < 2) {
          expect(finger.y - wrist.y).toBeGreaterThan(0.075);
          expect(wrist.distanceTo(joint(model, 'lowerarm_r'))).toBeCloseTo(0.28, 4);
          xs.push(wrist.x);
        }
        prev = wrist;
      }
      const reversals = xs.filter(
        (v, i) => i > 0 && i + 1 < xs.length && (v - xs[i - 1]) * (xs[i + 1] - v) < 0,
      );
      expect(reversals.length).toBeGreaterThanOrEqual(4);
      expect(prev!.y).toBeLessThan(1.15);
    }
    expect(gestureMotion(playerGesture('point', 1, 0.65)).reach.x).toBeLessThan(0);
    expect(playerGesture('wave', 2.6, 0).amount).toBe(0);
  });
  it('keeps first-person arms, torso and boots and leaves other players intact', () => {
    const a = new SkierModel(),
      b = new SkierModel(),
      original = b.human.mesh.geometry;
    a.firstPerson(true);
    expect(a.human.mesh.geometry.attributes.position).toBe(original.attributes.position);
    expect(a.human.mesh.geometry.index!.count).toBeLessThan(original.index!.count);
    expect(a.human.mesh.geometry.index!.count).toBeGreaterThan(12000);
    expect(b.human.mesh.geometry).toBe(original);
    expect(a.root.getObjectByName('helmet-and-goggles')!.visible).toBe(false);
    a.firstPerson(false);
    expect(a.human.mesh.geometry).toBe(original);
    expect(a.root.getObjectByName('helmet-and-goggles')!.visible).toBe(true);
  });
  it('preserves a reproducible skin and the near and crowd triangle budgets', () => {
    for (const suffix of ['', '-crowd']) {
      const m = read(suffix);
      expect(m.panels).toContain('Storm shell');
      expect(m.panels).toContain('Folded hood');
      expect(m.index.length / 3).toBeLessThanOrEqual(suffix ? 12000 : 72000);
      const count = m.position.length / 3;
      expect(m.index.every((i: number) => i >= 0 && i < count)).toBe(true);
      expect(new Set(m.index).size).toBe(count);
      expect(m.skinIndex.every((i: number) => i >= 0 && i < m.bones.length)).toBe(true);
      let error = 0;
      for (let i = 0; i < count; i++)
        error = Math.max(
          error,
          Math.abs(m.skinWeight.slice(i * 4, i * 4 + 4).reduce((a: number, b: number) => a + b, 0) - 1),
        );
      expect(error).toBeLessThan(0.001);
    }
  });
  it('reacts to a fall ahead, leaves a clear lane alone and eases off for a trailing companion', () => {
    const st = createSkier({ x: 0, y: 0, z: 0 }, 0);
    st.speed = 9;
    st.mode = 'skiing';
    const traffic = new GuestTraffic();
    const react = (x: number, z: number, fallen = false, friend = false) => {
      const cmd = { steer: 0, plow: 0, push: true, tuck: true, stop: false };
      traffic.begin(st);
      traffic.notice({ x, y: 0, z }, fallen, friend);
      traffic.respond(cmd, 0.1);
      return cmd;
    };
    expect(react(5, -3).plow).toBe(0);
    const a = react(0.4, -2, true);
    expect(a.steer).toBeLessThan(0);
    expect(a.plow).toBeGreaterThan(0.6);
    expect(a.tuck).toBe(false);
    expect(react(0, 20).plow).toBe(0);
    expect(react(0, 20, false, true).plow).toBeGreaterThan(0);
    expect(skierProfile('racer', 22)).toEqual(skierProfile('racer', 22));
    expect(skierProfile('racer', 22).targetSpeed).toBeLessThan(18);
    expect(skierProfile('beginner', 22).targetSpeed).toBeLessThan(
      skierProfile('intermediate', 22).targetSpeed,
    );
  });
  it('reaches the moving Primo restraint without stretching the arm', () => {
    const model = new SkierModel();
    for (const angle of [0,.25,.5,.8,1]) {
      model.update({...pose, sitting:1, restraint:{angle,radius:.785}});
      const hand = joint(model,'hand_r');
      const center = new THREE.Vector3(.145,.925-.04*Math.cos(angle)+.785*Math.sin(angle),
        .49-.04*Math.sin(angle)-.785*Math.cos(angle));
      expect(hand.distanceTo(joint(model,'upperarm_r'))).toBeLessThan(.581);
      expect(hand.add(new THREE.Vector3(0,-.056,-.022)).distanceTo(center)).toBeLessThan(.05);
    }
  });
});
