import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { SALON_PASSWORD, USERS, apiAs, openSalonInSupportMode, provisionSalon, signInAs, signInWith } from './helpers';

// VSCodesLabs is the platform administrator: the developer. They decide which screens are live for owners and staff in
// every salon, and see every screen themselves, also inside a salon in support mode (support mode itself is covered in
// platform.spec.ts). Each test uses its own salon, and the one release switch used here (Customer groups) is put back in
// `finally`, so the demo salon and the other tests are not disturbed.

const scan = async (page: Page) => {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return results.violations.map((v) => `${v.id} (${v.impact}): ${v.help}\n    ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join('\n    ')}`);
};

test.describe('Screen releases', () => {
  test('a screen switched back into development disappears for the owner, stays open for the developer, and returns when released', async ({ page, browser, request }) => {
    const salon = await provisionSalon(request);
    const platform = await apiAs(request, USERS.platform);
    // Start from a released screen even if an earlier attempt stopped before its clean-up.
    await platform.put('/platform/screens/customer_groups', { status: 'live', note: null });
    const baseURL = test.info().project.use.baseURL;
    const devContext = await browser.newContext({ baseURL });
    const dev = await devContext.newPage();
    try {
      // The owner can use Customer groups today.
      await signInWith(page, salon.ownerEmail, SALON_PASSWORD);
      await expect(page).toHaveURL(/\/dashboard$/);
      await page.goto('/customers/segments');
      await expect(page.getByRole('heading', { name: 'Customer groups', exact: true })).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Customer groups' })).toBeVisible();

      // The developer takes it back into development from the release screen, after a confirmation.
      await signInAs(dev, USERS.platform, '/platform/screens');
      await expect(dev.getByRole('heading', { name: 'Screen releases' })).toBeVisible();
      expect(await scan(dev), 'release screen').toEqual([]);
      const toggle = dev.getByRole('switch', { name: /Customer groups/ });
      await expect(toggle).toBeChecked();
      await toggle.click();
      const confirm = dev.getByRole('dialog', { name: /Take “Customer groups” back into development\?/ });
      await expect(confirm).toBeVisible();
      await confirm.getByRole('button', { name: 'Take it back' }).click();
      await expect(dev.getByText('Customer groups is back in development')).toBeVisible();
      await expect(toggle).not.toBeChecked();

      // The owner now gets a calm "not ready yet" page instead of the screen, and the menu no longer offers it.
      await page.reload();
      await expect(page.getByRole('heading', { name: 'Customer groups is not ready yet' })).toBeVisible();
      expect(await scan(page), 'not ready page').toEqual([]);
      await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Customers' }).click();
      await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Customer list' })).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Customer groups' })).toHaveCount(0);

      // The developer, inside the same salon in support mode, still gets the screen and sees it marked.
      await openSalonInSupportMode(dev, salon);
      await dev.goto('/customers/segments');
      await expect(dev.getByRole('heading', { name: 'Customer groups', exact: true })).toBeVisible();
      // The menu opens the group of the page you are on, so Customers is already open here.
      await expect(dev.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Customers' })).toHaveAttribute('aria-expanded', 'true');
      await expect(dev.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /Customer groups.*In development/ })).toBeVisible();

      // Releasing it brings it back for the owner.
      await dev.getByRole('button', { name: 'Back to platform' }).click();
      await expect(dev.getByRole('heading', { name: 'Platform', level: 1 })).toBeVisible();
      await dev.getByRole('link', { name: 'Screens' }).first().click();
      await expect(dev.getByRole('heading', { name: 'Screen releases' })).toBeVisible();
      await dev.getByRole('switch', { name: /Customer groups/ }).click();
      await dev.getByRole('dialog', { name: /Release “Customer groups” to everyone\?/ }).getByRole('button', { name: 'Make it live' }).click();
      await expect(dev.getByText('Customer groups is live for everyone')).toBeVisible();
      await page.reload();
      await expect(page.getByRole('heading', { name: 'Customer groups', exact: true })).toBeVisible();
    } finally {
      await platform.put('/platform/screens/customer_groups', { status: 'live', note: null });
      await devContext.close();
      await salon.dispose();
    }
  });
});
