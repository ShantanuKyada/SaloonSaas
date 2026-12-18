import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { SALON_PASSWORD, USERS, apiAs, provisionSalon, signInAs, signInWith } from './helpers';

// VSCodesLabs is the platform administrator: the developer. They open any salon, work inside it with every screen, and
// decide which screens are live for owners and staff. Each test uses its own salon, and the one release switch used here
// (Customer groups) is put back in `finally`, so the demo salon and the other tests are not disturbed.

const scan = async (page: Page) => {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return results.violations.map((v) => `${v.id} (${v.impact}): ${v.help}\n    ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join('\n    ')}`);
};

async function openSalonFromPlatform(page: Page, name: string) {
  await page.getByRole('tab', { name: 'Salons' }).click();
  await expect(page.getByRole('heading', { name: 'Platform' })).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search salons' }).fill(name);
  await page.getByRole('button', { name: `Open ${name} as a developer` }).click();
}

test.describe('Developer mode', () => {
  test('VSCodesLabs opens a salon, sees it as the owner would, and can go back', async ({ page, request }) => {
    const salon = await provisionSalon(request);
    try {
      await signInAs(page, USERS.platform, '/platform');
      await expect(page.getByText('VSCodesLabs')).toBeVisible();
      await openSalonFromPlatform(page, salon.name);

      // Inside the salon: its normal screens, the owner's menu, and a clear notice that this is developer mode.
      await expect(page).toHaveURL(/\/dashboard$/);
      await expect(page.getByText(`Developer mode: you are working inside ${salon.name}`)).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Front desk' })).toBeVisible();
      await page.goto('/users');
      await expect(page.getByRole('heading', { name: 'Users and roles' })).toBeVisible();
      await expect(page.getByRole('row').filter({ hasText: 'E2E Owner' })).toBeVisible();

      // The salon survives a reload (it is remembered for this tab) and the work is recorded under the developer.
      await page.reload();
      await expect(page.getByText(`Developer mode: you are working inside ${salon.name}`)).toBeVisible();
      await page.goto('/customers');
      await page.getByRole('button', { name: 'Add customer' }).first().click();
      const dialog = page.getByRole('dialog', { name: 'Add customer' });
      await dialog.getByLabel('Full name').fill('Added By Developer');
      await dialog.getByLabel('Mobile number').fill('9811100077');
      await dialog.getByRole('button', { name: 'Add customer' }).click();
      await expect(page.getByText('Added By Developer added')).toBeVisible();
      await expect(page.getByRole('row').filter({ hasText: 'Added By Developer' })).toBeVisible();

      await page.getByRole('button', { name: `Leave ${salon.name}` }).click();
      await expect(page).toHaveURL(/\/platform$/);
      await expect(page.getByText('Developer mode: you are working inside')).toHaveCount(0);
    } finally {
      await salon.dispose();
    }
  });

  test('the owner of the salon never sees developer mode or the platform', async ({ page, request }) => {
    const salon = await provisionSalon(request);
    try {
      await signInWith(page, salon.ownerEmail, SALON_PASSWORD);
      await expect(page).toHaveURL(/\/dashboard$/);
      await expect(page.getByText('Developer mode')).toHaveCount(0);
      await page.goto('/platform');
      await expect(page.getByRole('heading', { name: 'This page is not part of your role' })).toBeVisible();
      // Sending the developer's header by hand changes nothing for an owner.
      const login = await page.request.post('/api/v1/auth/login', { data: { identifier: salon.ownerEmail, password: SALON_PASSWORD }, headers: { 'X-Requested-With': 'salonos' } });
      const token = (await login.json()).data.accessToken as string;
      const res = await page.request.get('/api/v1/auth/me', { headers: { Authorization: `Bearer ${token}`, 'X-Acting-Organization': '00000000-0000-4000-8000-000000000000' } });
      const me = (await res.json()).data as { developer: boolean; actingAs: unknown; organization: { code: string } };
      expect(me).toMatchObject({ developer: false, actingAs: null, organization: { code: salon.code } });
    } finally {
      await salon.dispose();
    }
  });

  test('a screen switched back into development disappears for the owner, stays open for the developer, and returns when released', async ({ page, browser, request }) => {
    const salon = await provisionSalon(request);
    const platform = await apiAs(request, USERS.platform);
    const baseURL = test.info().project.use.baseURL;
    const devContext = await browser.newContext({ baseURL });
    const dev = await devContext.newPage();
    try {
      // The owner can use Customer groups today.
      await signInWith(page, salon.ownerEmail, SALON_PASSWORD);
      await expect(page).toHaveURL(/\/dashboard$/);
      await page.goto('/customers/segments');
      await expect(page.getByRole('heading', { name: 'Customer groups' })).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Customer groups' })).toBeVisible();

      // The developer takes it back into development from the release screen, after a confirmation.
      await signInAs(dev, USERS.platform, '/platform');
      await dev.getByRole('tab', { name: 'Screen releases' }).click();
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

      // The developer, inside the same salon, still gets the screen and sees it marked.
      await openSalonFromPlatform(dev, salon.name);
      await expect(dev).toHaveURL(/\/dashboard$/);
      await dev.goto('/customers/segments');
      await expect(dev.getByRole('heading', { name: 'Customer groups' })).toBeVisible();
      await dev.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Customers' }).click();
      await expect(dev.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /Customer groups.*In development/ })).toBeVisible();

      // Releasing it brings it back for the owner.
      await dev.goto('/platform');
      await dev.getByRole('tab', { name: 'Screen releases' }).click();
      await dev.getByRole('switch', { name: /Customer groups/ }).click();
      await dev.getByRole('dialog', { name: /Release “Customer groups” to everyone\?/ }).getByRole('button', { name: 'Make it live' }).click();
      await expect(dev.getByText('Customer groups is live for everyone')).toBeVisible();
      await page.reload();
      await expect(page.getByRole('heading', { name: 'Customer groups' })).toBeVisible();
    } finally {
      await platform.put('/platform/screens/customer-groups', { status: 'live', note: null });
      await devContext.close();
      await salon.dispose();
    }
  });
});
