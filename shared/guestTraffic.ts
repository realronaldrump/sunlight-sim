import type { SkiInput, SkierState, Vec3 } from './skiPhysics';
import { PERSONAS, type BotConfig, type Persona } from './skiBot';

const clamp = (x: number, low: number, high: number) => Math.max(low, Math.min(x, high));

/** Regular resort visitors use bounded speeds even when they have a racing stance. */
export function skierProfile(persona: Persona, seed: number): BotConfig {
  const fraction = (Math.imul(seed, 0x9e3779b1) >>> 0) / 0x100000000;
  const base = PERSONAS[persona];
  return {
    ...base,
    targetSpeed: (persona === 'racer' ? 15 : base.targetSpeed) * (0.87 + 0.26 * fraction),
    lookAhead: base.lookAhead * (0.95 + fraction * 0.1),
    cadence: 0.86 + 0.31 * fraction,
  };
}

/** Per-agent decision filter. Works on normal steering and braking inputs only.
 * Nearby downhill traffic has priority. Hysteresis prevents indecision when
 * another skier is directly ahead, and off-line looks lag a passing guest. */
export class GuestTraffic {
  private threat = 0;
  private side = 1;
  private gaze = 0;
  private gap = 0;
  private approach = 0;
  private focus = 0;
  private fall = false;
  private stick = 0;
  private st!: SkierState;
  private sin = 0;
  private cos = 1;
  glance = 0;

  begin(st: SkierState) {
    this.st = st;
    this.sin = Math.sin(st.heading);
    this.cos = Math.cos(st.heading);
    this.threat = this.focus = this.approach = this.gap = 0;
    this.fall = false;
  }

  notice(p: Vec3, fallen = false, companion = false) {
    const st = this.st,
      dx = p.x - st.pos.x,
      dz = p.z - st.pos.z;
    if (Math.abs(dx) > 45 || Math.abs(dz) > 45) return;
    const forward = -this.sin * dx - this.cos * dz,
      lateral = this.cos * dx - this.sin * dz;
    const d = Math.hypot(dx, dz);
    if (d < 0.02 || Math.abs(p.y - st.pos.y) > 2 + d * 0.8) return;
    if (companion && forward < -5 && d < 44) this.gap = Math.max(this.gap, clamp((-forward - 5) / 15, 0, 1));
    const interest = (fallen ? 2 : companion ? 1.5 : 0.85) * clamp(1 - d / 16, 0, 1);
    if (interest > this.focus && forward > -3) {
      this.focus = interest;
      this.gaze = clamp(-Math.atan2(lateral, Math.max(0.5, forward)), -0.9, 0.9);
    }
    const reach = clamp(st.speed * 1.18, 4, 20);
    if (forward < 0.12 || forward > reach) return;
    const close = 1 - forward / reach;
    const risk = (1 - Math.abs(lateral) / (fallen ? 3.7 : 2.45)) * close;
    if (risk > this.threat) {
      this.threat = risk;
      this.approach = lateral;
      this.fall = fallen;
    }
  }

  respond(input: SkiInput, dt: number) {
    this.stick -= dt;
    const turn = this.gap > 0.42 ? 0.78 * this.side : this.gaze * Math.min(1, this.focus * 1.4);
    this.glance += (turn - this.glance) * (1 - Math.exp(-5 * dt));
    if (this.st.mode !== 'skiing' && this.st.mode !== 'standing') return;
    const caution = Math.max(this.threat, this.gap * 0.65);
    if (caution <= 0.04) return;
    input.tuck = false;
    if (this.st.speed > 2) {
      input.push = false;
      input.plow = Math.max(input.plow, clamp(caution * (this.fall ? 1.7 : 1.04), 0, 1));
    }
    if (this.threat > 0.04) {
      if (this.stick <= 0 || Math.abs(this.approach) > 1.3) {
        this.side = this.approach > 0 ? -1 : 1;
        this.stick = 0.62;
      }
      const steer = clamp(this.threat * 1.7, 0, 0.94);
      input.steer = input.steer * (1 - steer) + this.side * steer;
    }
  }
}
