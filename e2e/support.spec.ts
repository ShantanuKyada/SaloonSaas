import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { USERS, signInAs, uniqueName } from './helpers';

// Help & support: the front desk reports a problem, the SalonOS team answers, the salon sees the reply and closes it.

test.describe('Support tickets', () => {
  test('the desk reports a problem, the SalonOS team replies, and the salon marks it sorted', async ({ page, browser }) => {
    const subject = uniqueName('Receipt prints twice');

    // The receptionist reports it from the account menu, on the screen where it happened.
    await signInAs(page, USERS.rajkotReception, '/billing/bills');
    await page.getByRole('button', { name: /account menu/ }).click();
    await page.getByRole('menuitem', { name: 'Report a problem' }).click();
    const drawer = page.getByRole('dialog', { name: 'Raise a ticket' });
    await drawer.getByLabel('What is it about?').selectOption({ label: 'Something is not working' });
    await drawer.getByLabel('Title').fill(subject);
    await drawer.getByLabel('Details').fill('Every receipt prints two copies since this morning.');
    await drawer.getByRole('button', { name: 'Send to SalonOS' }).click();
    await expect(page.getByRole('heading', { name: subject })).toBeVisible();
    await expect(page.getByText('Raised', { exact: true })).toBeVisible();

    // The SalonOS team sees it waiting, replies, and leaves it pending with the salon.
    const team = await (await browser.newContext()).newPage();
    await signInAs(team, USERS.platform, '/platform/support');
    await team.getByRole('table').getByText(subject).click();
    await expect(team.getByText('/billing/bills')).toBeVisible(); // the screen it was reported from
    await team.getByLabel('Reply to the salon').fill('Please check the printer settings: copies should be 1.');
    await expect(team.getByLabel('Status after this')).toHaveValue('pending');
    await team.getByRole('button', { name: 'Send reply' }).click();
    await expect(team.getByText('Reply sent')).toBeVisible();

    // The salon sees the reply and that it is waiting for them, then closes the ticket.
    await page.reload();
    await expect(page.getByText('Please check the printer settings: copies should be 1.')).toBeVisible();
    await expect(page.getByText('Waiting for your reply')).toBeVisible();
    const violations = (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations;
    expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await page.getByRole('button', { name: 'It’s sorted' }).click();
    await expect(page.getByText('Marked as resolved', { exact: true })).toBeVisible();
    await expect(page.getByText('Resolved', { exact: true }).first()).toBeVisible();
  });
});
