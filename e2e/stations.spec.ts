import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { USERS, signInAs, uniqueName } from './helpers';

// Chairs & stations: how many places a branch has for a kind of service, so it never books more at once.

test.describe('Chairs & stations', () => {
  test('the owner sets how many pedicure stations a branch has, links the service, then removes it', async ({ page }) => {
    const name = uniqueName('Pedicure station');
    await signInAs(page, USERS.owner, '/services/stations');
    await expect(page.getByRole('heading', { name: 'Chairs & stations' })).toBeVisible();
    // The demo salon comes with hair chairs at both branches.
    await expect(page.getByText('3 at Glow Ahmedabad · 4 at Glow Rajkot')).toBeVisible();

    await page.getByRole('button', { name: 'Add chair or station' }).first().click();
    const drawer = page.getByRole('dialog', { name: 'Add chair or station' });
    await drawer.getByLabel('Name').fill(name);
    await drawer.getByLabel('Glow Ahmedabad').fill('1');
    await drawer.getByRole('checkbox', { name: /^Pedicure( Now:.*)?$/ }).check();
    await drawer.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByText(`${name} added`)).toBeVisible();
    const row = page.getByRole('listitem').filter({ hasText: name });
    await expect(row.getByText('1 at Glow Ahmedabad')).toBeVisible();
    await expect(row.getByText('Needed by Pedicure')).toBeVisible();

    // The "added" toast is left out: while it fades in, its colours are measured half-blended.
    const violations = (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).exclude('[data-sonner-toaster]').analyze()).violations;
    expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

    // The service shows where it is done.
    await page.goto('/services');
    await page.getByRole('table').getByText('Pedicure', { exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Edit Pedicure' }).getByLabel('Done on')).toHaveValue(/.+/);
    await expect(page.getByRole('dialog', { name: 'Edit Pedicure' }).getByLabel('Done on').locator('option:checked')).toHaveText(name);
    await page.getByRole('button', { name: 'Cancel' }).click();

    // Removing it lifts the limit.
    await page.goto('/services/stations');
    await page.getByRole('button', { name: `Actions for ${name}` }).click();
    await page.getByRole('menuitem', { name: 'Remove' }).click();
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(page.getByRole('listitem').filter({ hasText: name })).toHaveCount(0);
  });
});
