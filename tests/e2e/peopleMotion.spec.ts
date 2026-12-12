import { test, expect } from '@playwright/test';

test('first-person gloves follow a wave and a visible guest waves back', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.goto('/?autostart=1&name=Guest&mute=1&quality=medium&snowmemory=0');
  await page.waitForFunction(
    () => (window as any).game?.ready && (window as any).game?.baseLife?.stats().built,
    null,
    { timeout: 120000 },
  );
  const before = await page.evaluate(() => {
    const g = (window as any).game;
    g.camRig.mode = 'first';
    g.camRig.reset();
    const p = g.baseLife.people.find((p: any) => p.kind === 'group' && p.visible && p.skis === 'planted');
    if (!p) throw new Error('missing conversation');
    const heading = p.st.heading;
    const pos = {
      x: p.st.pos.x - 3 * Math.sin(heading),
      y: p.st.pos.y,
      z: p.st.pos.z - 3 * Math.cos(heading),
    };
    const replied = g.baseLife.greet(pos, heading + Math.PI);
    const guest = g.baseLife.people.find((p: any) => p.reply);
    const index = g.player.model.human.mesh.geometry.index.count;
    const trace: any[] = [];
    (window as any).trace = trace;
    g.onFrame.push(() => {
      const m = g.player.model,
        bone = (a: any, s: string) => a.human.mesh.skeleton.bones.find((b: any) => b.name === s);
      const tip = bone(m, 'middle_03_r'),
        wrist = bone(m, 'hand_r');
      const point = tip.getWorldPosition(g.camera.position.clone()).project(g.camera);
      trace.push({
        palm: tip.position.y - wrist.position.y,
        x: wrist.position.x,
        inside: Math.abs(point.x) < 1 && Math.abs(point.y) < 1 && point.z < 1,
        other: guest ? bone(guest.model, 'hand_r').position.y : 0,
        mode: m.human.mesh.geometry.index.count,
        active: !!g.gestureState,
      });
    });
    return { replied, index };
  });
  expect(before.replied).toBe(true);
  await page.keyboard.press('1');
  await page.waitForFunction(
    () => {
      const t = (window as any).trace;
      return t.some((s: any) => s.active) && !t.at(-1).active;
    },
    null,
    { timeout: 45000 },
  );
  const trace = await page.evaluate(() => (window as any).trace);
  const waves = trace.filter((s: any) => s.palm > 0.07 && s.active);
  expect(waves.length).toBeGreaterThan(4);
  expect(waves.some((s: any) => s.inside)).toBe(true);
  expect(Math.max(...waves.map((s: any) => s.x)) - Math.min(...waves.map((s: any) => s.x))).toBeGreaterThan(
    0.1,
  );
  expect(Math.max(...trace.map((s: any) => s.other))).toBeGreaterThan(1.51);
  expect(waves[0].mode).toBeLessThan(before.index);
  await page.evaluate(() => {
    const g = (window as any).game;
    g.camRig.mode = 'chase';
    g.camRig.reset();
  });
  await expect
    .poll(() => page.evaluate(() => (window as any).game.player.model.human.mesh.geometry.index.count))
    .toBe(before.index);
  expect(errors).toEqual([]);
});
