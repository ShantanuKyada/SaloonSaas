import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { apiAs, signInAs, signInWith, USERS } from './helpers';

// The platform's "Add a business" wizard: a clinic set up in seven steps, then opened by its owner in the clinic's
// own words, colour, logo, fields and setup guide.

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

test('the platform sets up a clinic with the wizard, and its owner finds it ready', async ({ page, browser, request }) => {
  const platform = await apiAs(request, USERS.platform);
  const code = `wiz-${Math.random().toString(36).slice(2, 8)}`;
  const ownerEmail = `owner-${code}@e2e.test`;
  let orgId: string | null = null;
  const next = () => page.getByRole('button', { name: /^Next/ }).click();
  const heading = (name: string) => expect(page.getByRole('heading', { level: 2, name })).toBeVisible();
  try {
    await signInAs(page, USERS.platform, '/platform/salons');
    await page.getByRole('link', { name: 'Add a business' }).click();
    await expect(page).toHaveURL(/\/platform\/salons\/new$/);

    // 1. The business. Nothing entered: the step says what is missing and stays.
    await next();
    await expect(page.getByText('Use 2–40 lowercase letters, numbers or dashes')).toBeVisible();
    await page.getByLabel('Business name').fill('Sunrise Family Clinic');
    await expect(page.getByLabel('Web code')).toHaveValue('sunrise-family-clinic');
    await page.getByLabel('Web code').fill(code);
    await next();

    // 2. The industry fills in the steps after it.
    await heading('Industry');
    await next();
    await expect(page.getByText('Choose the kind of business')).toBeVisible();
    await page.getByRole('radio', { name: /^Clinic/ }).click();
    await next();

    // 3. Features and setup, from the clinic's defaults.
    await heading('Features and setup');
    await expect(page.getByRole('switch', { name: /^Packages and combos/ })).not.toBeChecked();
    await expect(page.getByRole('switch', { name: /^Online booking/ })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: /^Blood group/ })).toBeChecked();
    await expect(page.getByLabel('Room preparation time')).toHaveValue('5');
    await page.getByRole('switch', { name: /^Campaigns/ }).click();
    await page.getByRole('checkbox', { name: /^Emergency contact/ }).click();
    await page.getByRole('checkbox', { name: /^Ongoing conditions/ }).click();
    await next();

    // 4. Branding: a faint colour is caught, a readable one and a logo are kept, and the preview uses the clinic's words.
    await heading('Branding');
    await expect(page.getByRole('img', { name: /^Preview of Sunrise Family Clinic/ })).toContainText('Patients');
    await page.getByLabel('Brand colour').fill('#fde047');
    await expect(page.getByText(/too faint/)).toBeVisible();
    await page.getByLabel('Brand colour').fill('#0f766e');
    await expect(page.getByText(/easy to read/)).toBeVisible();
    await page.getByLabel('Choose a logo image').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
    await expect(page.getByRole('img', { name: 'Chosen logo' })).toBeVisible();
    const violations = (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations;
    expect(violations.map((v) => `${v.id}: ${v.help} (${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(', ')})`)).toEqual([]);
    await next();

    // 5. Locations, hours and the owner. Two locations with one code, and closing before opening, are both caught.
    await heading('Locations and owner');
    await page.getByRole('button', { name: 'Add another location' }).click();
    const second = page.getByRole('listitem', { name: 'Location 2' });
    await second.getByLabel('Location name').fill('City centre');
    await second.getByLabel('Code').fill('main');
    await page.getByLabel('Saturday closes').fill('08:00');
    await page.getByLabel('Owner’s full name').fill('Dr Asha Mehta');
    await page.getByLabel('Owner’s email').fill(ownerEmail);
    const password = await page.getByLabel('Temporary password').inputValue();
    expect(password).toMatch(/^.{10,}$/);
    await next();
    await expect(second.getByText('Each location needs its own code')).toBeVisible();
    await expect(page.getByText('Opening time must be before closing time')).toBeVisible();
    await second.getByLabel('Code').fill('CITY');
    await page.getByLabel('Saturday closes').fill('14:00');
    await next();

    // 6. Plan: the free trial.
    await heading('Plan');
    await next();

    // 7. Review, then create.
    await heading('Review and create');
    const review = page.getByRole('region', { name: 'Features and setup' });
    await expect(review).toContainText('Packages and combos, Memberships, Campaigns');
    await expect(review).toContainText('Emergency contact (patient)');
    await expect(page.getByRole('region', { name: 'Locations and owner' })).toContainText('Mon–Fri 09:00–18:00 · Sat 09:00–14:00 · closed Sun');
    await page.getByRole('button', { name: 'Create business' }).click();
    await expect(page.getByText('Sunrise Family Clinic created.')).toBeVisible();
    await expect(page).toHaveURL(/\/platform\/salons\/[0-9a-f-]{36}$/);
    orgId = page.url().split('/').pop()!;

    const detail = await platform.get<{ industry: string; disabledFeatures: string[]; branches: Array<{ code: string }>; logoUrl: string | null }>(`/platform/organizations/${orgId}`);
    expect(detail.industry).toBe('clinic');
    expect(detail.disabledFeatures.sort()).toEqual(['campaigns', 'memberships', 'packages']);
    expect(detail.branches.map((b) => b.code).sort()).toEqual(['CITY', 'MAIN']);
    expect(detail.logoUrl).toBeTruthy();

    // The owner signs in with the temporary password, chooses their own, and finds a clinic.
    const owner = await (await browser.newContext()).newPage();
    await signInWith(owner, ownerEmail, password);
    await expect(owner).toHaveURL(/\/change-password$/);
    await owner.getByLabel('Current password').fill(password);
    await owner.getByLabel('New password').fill('E2eClinic#2026');
    await owner.getByRole('button', { name: 'Save new password' }).click();
    await expect(owner).not.toHaveURL(/\/change-password$/);
    await expect(owner.getByRole('heading', { name: 'How is the clinic doing?' })).toBeVisible();
    await expect(owner.getByRole('button', { name: 'Patients' })).toBeVisible();
    await expect(owner.getByText('Finish setting up your clinic')).toBeVisible();

    await owner.goto('/settings/setup');
    await expect(owner.getByRole('heading', { name: 'Set up your clinic' })).toBeVisible();
    await expect(owner.getByRole('heading', { name: 'Practitioners', exact: true })).toBeVisible();
    await expect(owner.getByText('doctors, therapists and nurses')).toBeVisible();
    await expect(owner.getByText(/in groups such as Consultations or Follow-ups/)).toBeVisible();

    await owner.goto('/settings?tab=fields');
    const fields = owner.getByRole('list', { name: 'Patient fields' });
    await expect(fields.getByRole('listitem')).toHaveText([/Allergies/, /Blood group/, /Emergency contact/]);
    await expect(owner.getByRole('list', { name: 'Appointment fields' })).toContainText('Reason for visit');
  } finally {
    if (orgId) await platform.patch(`/platform/organizations/${orgId}`, { status: 'archived' });
  }
});

test('leaving the wizard part-way asks first', async ({ page }) => {
  await signInAs(page, USERS.platform, '/platform/salons/new');
  await page.getByLabel('Business name').fill('Half-done Studio');
  await page.getByRole('link', { name: 'Salons' }).first().click();
  const ask = page.getByRole('dialog', { name: 'Leave without creating the business?' });
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: 'Stay' }).click();
  await expect(page).toHaveURL(/\/platform\/salons\/new$/);
  await expect(page.getByLabel('Business name')).toHaveValue('Half-done Studio');
});
