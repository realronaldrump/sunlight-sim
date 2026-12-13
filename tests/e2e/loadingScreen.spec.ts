import { expect, test } from '@playwright/test';

test('the lift follows startup, then hands off to a playable menu', async ({ page }) => {
  // Hold a real early request. The screen must paint before any resort data arrives.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/world/resort.json', async (route) => {
    await gate;
    await route.continue();
  });
  const loader = page.locator('#loading');
  const progress = page.getByRole('progressbar', { name: 'Loading the game' });
  const lift = loader.locator('.carrier');
  const position = () =>
    lift.evaluate((el) => {
      const line = el.parentElement!.getBoundingClientRect();
      const car = el.getBoundingClientRect();
      return [(car.x - line.x) / line.width, (car.y - line.y) / line.height];
    });
  try {
    await page.goto('/?ambient=0&mute=1', { waitUntil: 'domcontentloaded' });
    await expect(loader.getByRole('heading', { name: 'Sunlight Mountain' })).toBeVisible();
    await expect(progress).toHaveAttribute('aria-valuenow', '12', { timeout: 45000 });
    await expect(loader.getByRole('status')).toHaveText('Loading runs & lifts');
    await expect(loader.locator('#load-percent')).toHaveText('12%');
    await loader
      .locator('img')
      .evaluateAll((images) => Promise.all(images.map((img) => (img as HTMLImageElement).decode())));
    await expect.poll(async () => (await position())[0]).toBeCloseTo(0.65 + 0.18 * 0.12, 3);
    const [x, y] = await position();
    expect(x + y).toBeCloseTo(1, 3);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(loader.locator('.skiers')).toHaveCSS('animation-name', 'none');
    await expect(lift).toHaveCSS('transition-duration', '0s');
    for (const [width, height] of [
      [390, 844],
      [844, 390],
      [733, 335],
      [1024, 768],
    ]) {
      await page.setViewportSize({ width, height });
      const poster = await loader.evaluate((el) => {
        const rect = (selector: string) => el.querySelector(selector)!.getBoundingClientRect();
        const title = rect('.masthead'),
          skiers = rect('.skiers'),
          status = rect('.departure');
        return {
          clear: skiers.left > title.right || skiers.top > title.bottom,
          visible: skiers.top > 0 && skiers.right < innerWidth && skiers.bottom < status.top,
          status:
            status.left >= 0 &&
            status.right <= innerWidth &&
            status.bottom <= innerHeight &&
            rect('#load-bar').width > 20,
        };
      });
      expect(poster, `${width} x ${height}`).toEqual({ clear: true, visible: true, status: true });
    }
    await page.emulateMedia({ reducedMotion: 'no-preference' });
  } finally {
    release();
  }
  await expect(loader).toBeHidden({ timeout: 120000 });
  await expect(loader.locator('#load-bar')).toHaveAttribute('aria-valuenow', '100');
  await expect(loader).toHaveCSS('pointer-events', 'none');
  await page.getByRole('button', { name: 'Ski solo' }).click();
  await page.waitForFunction(() => (window as any).game?.ready);
});

test('startup failures keep the message visible and stop progress', async ({ page }) => {
  await page.route('**/world/resort.json', (route) => route.abort());
  await page.goto('/?ambient=0&mute=1', { waitUntil: 'domcontentloaded' });
  const loader = page.locator('#loading');
  await expect(loader.getByRole('status')).toContainText('Failed to start', { timeout: 45000 });
  await expect(loader).toBeVisible();
  await expect(loader.locator('#load-bar')).toBeHidden();
  await expect(loader.locator('.skiers')).toHaveCSS('animation-name', 'none');
});
