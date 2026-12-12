import * as THREE from 'three/webgpu';
import type { LiftPath } from '../../../shared/lifts';
import captured from './assets/captured-motion.json';

const { sin, cos, PI } = Math;
const smooth = THREE.MathUtils.smoothstep;
const tau = 2 * PI;
export type Gesture = { kind: 'wave' | 'point' | 'signal'; amount: number; yaw?: number; elapsed?: number };
export const gestureDuration = { wave: 2.6, point: 3.2 };

export function playerGesture(kind: 'wave' | 'point', elapsed: number, yaw: number) {
  const left = gestureDuration[kind] - elapsed;
  return { kind, elapsed, yaw, amount: smooth(elapsed, 0, 0.46) * smooth(left, 0, 0.52) };
}

function sample(track: number[], phase: number) {
  const t = (phase - Math.floor(phase)) * track.length,
    i = Math.floor(t);
  return THREE.MathUtils.lerp(track[i], track[(i + 1) % track.length], t - i) / 127;
}

/** The walk clock advances with distance. Keep the stance boot fixed for the weight-bearing
 * half of each step, then ease through toe-off and heel strike using the recorded knee lift. */
export function gait(stride: number) {
  const phase = stride * 0.5 + 0.75;
  const w = captured.walk;
  const foot = (t: number, knee: number[]) => {
    const u = (t - Math.floor(t)) * 2;
    const swing = Math.max(0, u - 1);
    const lift = sin(PI * swing) ** 2;
    return {
      forward: u <= 1 ? 1 - 2 * u : 1 - 2 * u + 4 * smooth(swing, 0, 1),
      lift: lift * (0.44 + 0.56 * sample(knee, phase)),
      pitch: -sin(tau * swing) * 0.24,
    };
  };
  return {
    left: foot(phase, w.leftKnee),
    right: foot(phase + 0.5, w.rightKnee),
    rise: sample(w.rise, phase),
    roll: sample(w.roll, phase),
    yaw: sample(w.yaw, phase),
    leftArm: sample(w.leftArm, phase),
    rightArm: sample(w.rightArm, phase),
  };
}

/** The two tracks share a clock, including silences. Fade through rest at the splice. */
export function conversation(seconds: number, partner: number) {
  const phase = seconds / 16 - Math.floor(seconds / 16);
  const take = captured.talk[partner & 1];
  const blend = smooth(Math.min(phase, 1 - phase), 0, 0.052);
  const at = (track: number[]) => blend * sample(track, phase);
  return {
    shift: at(take.shift),
    turn: at(take.turn),
    nod: at(take.nod),
    lean: at(take.lean),
    left: at(take.left),
    right: at(take.right),
    leftSweep: at(take.leftSweep),
    rightSweep: at(take.rightSweep),
  };
}

/** A glance, shoulder lead, two broad arcs and a smaller farewell beat. The hand
 * trails the forearm. Stay in front of the goggle plane even at the inward extreme. */
export function gestureMotion(action: Gesture) {
  const k = action.amount;
  const t = action.elapsed ?? 0.9;
  const u = smooth(t, 0.25, 2.27);
  const phase = tau * (2.65 * u + 0.07 * sin(tau * u)) - 0.6;
  const amplitude = 1 - 0.46 * u;
  const arc = sin(phase) * amplitude;
  const wave = action.kind === 'wave';
  const yaw = THREE.MathUtils.clamp(action.yaw ?? 0, -1.65, 1.65);
  const look = wave ? -0.16 + 0.06 * arc : yaw * 0.68;
  const follow = wave ? -0.09 + 0.045 * arc : yaw * 0.29;
  const lead = action.elapsed === undefined ? k : smooth(t, 0, 0.28) * Math.min(1, k * 1.8);
  return {
    gaze: look * lead,
    turn: follow * lead,
    lift: k * (wave ? 0.042 : 0.022),
    roll: wave ? 0.37 * sin(phase - 0.74) * amplitude : 0,
    reach: wave
      ? new THREE.Vector3(
          0.055 + 0.108 * arc,
          0.092 + 0.034 * cos(phase * 2) * amplitude,
          -0.505 + 0.025 * arc,
        )
      : action.kind === 'signal'
        ? new THREE.Vector3(0.082, 0.528, -0.114)
        : new THREE.Vector3(-sin(yaw) * 0.545, -0.075, -cos(yaw) * 0.545),
  };
}

/** Aim the animated wrist through a lifted elbow without crossing the chest.
 * Clamp before solving so the forearm doesn't stretch on a long reach. */
export function gestureWrist(
  hand: THREE.Vector3,
  shoulder: THREE.Vector3,
  motion: ReturnType<typeof gestureMotion>,
  k: number,
) {
  const reach = motion.reach;
  const arc = 4 * k * (1 - k);
  hand.lerp(reach.clone().add(shoulder), k);
  hand.x += 0.09 * arc;
  hand.z -= 0.075 * arc;
  hand.sub(shoulder).clampLength(0.055, 0.578).add(shoulder);
}

export function skiStyle(level: 'beginner' | 'intermediate' | 'racer' | undefined) {
  return level === 'beginner' ? -1 : level === 'racer' ? 1 : 0;
}

/** Lift coordinates are shared by the local and interpolated remote rider. */
export function riderRestraint(path: LiftPath, chair: number, time: number) {
  if (path.def.name === 'Tercero') return undefined;
  const point = path.loopPoint(path.chairU(chair, time));
  return {
    angle: path.restraintAngle(point.h, point.uphill, true),
    radius: path.def.name === 'Primo' ? 0.785 : 0.85,
  };
}
