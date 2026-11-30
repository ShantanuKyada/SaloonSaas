import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { MANAGER_PASSWORD, SALON_PASSWORD, USERS, addManager, apiAs, apiWith, dateInDays, provisionSalon, signInAs, signInWith } from './helpers';

// The platform team's admin panel: the dashboard of plans and renewals, each salon's page, plans, features, screens per
// role, and support mode.

test.describe('Platform administration', () => {
  test('a trial ending soon shows on the dashboard and to the owner, and the salon is moved to paid from its page', async ({ page, browser, request }) => {
    const salon = await provisionSalon(request);
    try {
      const platform = await apiAs(request, USERS.platform);
      await platform.put(`/platform/organizations/${salon.id}/plan`, { plan: 'trial', endsOn: dateInDays(3) });

      // The owner is told before the trial runs out.
      const ownerPage = await (await browser.newContext()).newPage();
      await signInWith(ownerPage, salon.ownerEmail, SALON_PASSWORD);
      await expect(ownerPage).toHaveURL(/\/dashboard$/);
      await expect(ownerPage.getByText('Your free trial ends in 3 days')).toBeVisible();

      // The platform dashboard lists it under "Needs attention".
      await signInAs(page, USERS.platform, '/platform');
      await expect(page.getByRole('heading', { name: 'Platform', level: 1 })).toBeVisible();
      const attention = page.getByRole('table');
      await attention.getByText(`E2E Salon ${salon.code}`, { exact: true }).click();
      await expect(page.getByRole('heading', { name: new RegExp(`E2E Salon ${salon.code}`) })).toBeVisible();
      await expect(page.getByText('Trial ending soon').first()).toBeVisible();

      // Move to paid for 12 months, with a note.
      await page.getByRole('tab', { name: 'Plan' }).click();
      const planTab = page.getByRole('tabpanel', { name: 'Plan' });
      await planTab.getByLabel('Plan', { exact: true }).selectOption('paid');
      await page.getByRole('button', { name: '12 months' }).click();
      await page.getByLabel('Note').fill('Paid by UPI');
      await page.getByRole('button', { name: /^Move to paid until / }).click();
      await expect(page.getByText('Plan saved')).toBeVisible();
      await page.getByRole('tab', { name: 'History' }).click();
      await expect(page.getByText(/^Moved to the paid plan until .+ · Paid by UPI$/)).toBeVisible();
      const detail = await platform.get<{ subscription: { plan: string; state: string } }>(`/platform/organizations/${salon.id}`);
      expect(detail.subscription).toMatchObject({ plan: 'paid', state: 'paid' });
    } finally {
      await salon.dispose();
    }
  });

  test('a screen hidden from one role disappears for that role only', async ({ page, browser, request }) => {
    const salon = await provisionSalon(request);
    try {
      const manager = await addManager(request, await apiWith(request, salon.ownerEmail, SALON_PASSWORD), salon);
      await signInAs(page, USERS.platform, '/platform/salons');
      await page.getByRole('searchbox').fill(salon.code);
      await page.getByRole('table').getByText(`E2E Salon ${salon.code}`, { exact: true }).click();
      await page.getByRole('tab', { name: 'Screens by role' }).click();
      const reports = page.getByRole('checkbox', { name: 'Reports for Branch Manager' });
      await expect(reports).toBeChecked();
      const violations = (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations;
      expect(violations.map((v) => `${v.id}: ${v.help} (${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(', ')})`)).toEqual([]);
      await reports.uncheck();
      await expect(page.getByText('Screens saved')).toBeVisible();
      await expect(reports).not.toBeChecked();

      const managerPage = await (await browser.newContext()).newPage();
      await signInWith(managerPage, manager.email, MANAGER_PASSWORD);
      await expect(managerPage.getByRole('link', { name: 'Branch dashboard' })).toBeVisible();
      await expect(managerPage.getByRole('link', { name: 'Reports' })).toHaveCount(0);
      await managerPage.goto('/reports');
      await expect(managerPage.getByRole('heading', { name: 'This screen is not available for your role' })).toBeVisible();

      const ownerPage = await (await browser.newContext()).newPage();
      await signInWith(ownerPage, salon.ownerEmail, SALON_PASSWORD);
      await expect(ownerPage).toHaveURL(/\/dashboard$/);
      await expect(ownerPage.getByRole('link', { name: 'Reports' })).toBeVisible();
    } finally {
      await salon.dispose();
    }
  });

  test('switches a feature off for one salon, opens that salon in support mode, and comes back', async ({ page, browser, request }) => {
    const salon = await provisionSalon(request);
    try {
      await signInAs(page, USERS.platform, '/platform/salons');
      await page.getByRole('searchbox').fill(salon.code);
      await page.getByRole('table').getByText(`E2E Salon ${salon.code}`, { exact: true }).click();

      // Reports off: gone for the salon's own owner.
      await page.getByRole('tab', { name: 'Features' }).click();
      const reports = page.getByRole('switch', { name: /^Reports/ });
      await expect(reports).toBeChecked();
      await reports.click();
      await expect(page.getByText('Saved').first()).toBeVisible();
      await expect(reports).not.toBeChecked();
      const ownerPage = await (await browser.newContext()).newPage();
      await signInWith(ownerPage, salon.ownerEmail, SALON_PASSWORD);
      await expect(ownerPage).toHaveURL(/\/dashboard$/);
      await expect(ownerPage.getByRole('link', { name: 'Reports' })).toHaveCount(0);
      await ownerPage.goto('/reports');
      await expect(ownerPage.getByRole('heading', { name: 'This part of SalonOS is switched off for your salon' })).toBeVisible();

      // Support mode: the salon's own screens, with a banner and a way back.
      await page.getByRole('button', { name: 'Open salon (support mode)' }).click();
      await expect(page.getByText(`Support mode: E2E Salon ${salon.code}.`)).toBeVisible();
      await expect(page.getByRole('heading', { name: 'How is the salon doing?' })).toBeVisible();
      await page.goto('/customers');
      await expect(page.getByRole('heading', { name: 'Customers', level: 1 })).toBeVisible();
      await expect(page.getByText(`Support mode: E2E Salon ${salon.code}.`)).toBeVisible(); // survives a reload
      await page.getByRole('button', { name: 'Back to platform' }).click();
      await expect(page.getByRole('heading', { name: 'Platform', level: 1 })).toBeVisible();
      await expect(page.getByText('Support mode:')).toHaveCount(0);
    } finally {
      await salon.dispose();
    }
  });
});
