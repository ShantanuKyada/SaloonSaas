import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { provisionSalon, SALON_PASSWORD, signInWith } from './helpers';

// A business's own look and words (Settings → Branding), on a business of its own so the demo salon's words and
// colours stay as the other tests expect them.

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const primary = () => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim();

test('a clinic sees its own words, uploads its logo and icon, picks its colour and renames a word', async ({ page, request }) => {
  const salon = await provisionSalon(request, { industry: 'clinic' });
  try {
    await signInWith(page, salon.ownerEmail, SALON_PASSWORD);
    await expect(page).toHaveURL(/\/dashboard$/);
    const nav = page.getByRole('navigation', { name: 'Main' });
    // The platform made it a clinic, so the menu speaks of patients, not customers.
    await expect(nav).toContainText('Patients');
    await expect(nav).not.toContainText('Customers');

    await page.goto('/settings?tab=branding');
    await expect(page.getByText('Your industry: Clinic')).toBeVisible();

    // Logo and browser tab icon: uploaded, then shown in the menu and on the tab.
    await page.getByLabel('Choose a logo image').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
    await expect(page.getByText('Logo uploaded')).toBeVisible();
    await expect(page.locator('img[src*="/public/brand-assets/"]').first()).toBeVisible();
    await page.getByLabel('Choose a browser tab icon image').setInputFiles({ name: 'icon.png', mimeType: 'image/png', buffer: PNG });
    await expect(page.getByText('Browser tab icon uploaded')).toBeVisible();
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', /\/public\/brand-assets\/.+\/favicon\//);

    // Not an image: refused before it is sent.
    await page.getByLabel('Choose a logo image').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
    await expect(page.getByRole('alert').filter({ hasText: 'Choose a PNG, JPEG or WebP image.' })).toBeVisible();

    // A colour white text cannot sit on is flagged; a darker one is saved and used straight away.
    await page.getByLabel('Brand colour').fill('#fde047');
    await expect(page.getByText(/too faint/)).toBeVisible();
    await page.getByLabel('Brand colour').fill('#0f766e');
    await expect(page.getByText(/easy to read/)).toBeVisible();
    await page.getByLabel('People who book').fill('Guests');
    await page.getByRole('button', { name: 'Save changes' }).first().click();
    await expect(page.getByText('Branding saved')).toBeVisible();
    await expect(nav).toContainText('Guests');
    await expect.poll(() => page.evaluate(primary)).toBe('#0f766e');

    // The page stays accessible in the business's colour (toasts left out while they fade in).
    const violations = (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).exclude('[data-sonner-toaster]').analyze()).violations;
    expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

    // Back to the product's look: colour cleared, words back to the clinic's.
    await page.getByRole('button', { name: /Use the standard violet/ }).click();
    await page.getByLabel('People who book').fill('');
    await page.getByRole('button', { name: 'Save changes' }).first().click();
    await expect(nav).toContainText('Patients');
    await expect.poll(() => page.evaluate(primary)).not.toBe('#0f766e');
  } finally {
    await salon.dispose();
  }
});
