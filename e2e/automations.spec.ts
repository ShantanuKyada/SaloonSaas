import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { SALON_PASSWORD, USERS, apiAs, arrangeBooking, openSalonInSupportMode, provisionSalon, signInAs, signInWith, uniqueMobile, uniqueName } from './helpers';

// Messages → Automations: one screen to switch each automatic message on or off per channel, see how it is doing, and send
// a test to your own phone. Each test that changes a switch uses its own salon. Messaging runs in test mode here, so no
// message ever leaves the machine; "sent" means the server wrote it to its log.

const scan = async (page: Page) => {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return results.violations.map((v) => `${v.id} (${v.impact}): ${v.help}\n    ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join('\n    ')}`);
};

test.describe('Automations', () => {
  test('the developer switches messages on and off per channel, and the choice sticks', async ({ page, request }) => {
    const salon = await provisionSalon(request);
    try {
      await openSalonInSupportMode(page, salon);
      await page.goto('/notifications/automations');
      await expect(page.getByRole('heading', { name: 'Automations' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Sent automatically' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Sent when someone presses a button' })).toBeVisible();
      await expect(page.getByText('Test mode').first()).toBeVisible();
      expect(await scan(page), 'automations screen').toEqual([]);

      // Every salon starts with the confirmation on and the thank-you off.
      const confirmation = page.getByRole('switch', { name: 'WhatsApp for Booking confirmation' });
      const thanks = page.getByRole('switch', { name: 'WhatsApp for Thank you after the visit' });
      await expect(confirmation).toBeChecked();
      await expect(thanks).not.toBeChecked();

      await confirmation.click();
      await expect(confirmation).not.toBeChecked();
      await thanks.click();
      await expect(thanks).toBeChecked();
      await page.reload();
      await expect(page.getByRole('switch', { name: 'WhatsApp for Booking confirmation' })).not.toBeChecked();
      await expect(page.getByRole('switch', { name: 'WhatsApp for Thank you after the visit' })).toBeChecked();
      // Email for the same message was not touched.
      await expect(page.getByRole('switch', { name: 'Email for Booking confirmation' })).toBeChecked();

      // The button-triggered messages say where the button is.
      await expect(page.getByText('Billing → Pending payments → Remind')).toBeVisible();
      await expect(page.getByText('Billing → Bills → open a bill → Send bill')).toBeVisible();
    } finally {
      await salon.dispose();
    }
  });

  test('sends a test to a phone, and shows the WhatsApp text in the form Meta asks for', async ({ page, request }) => {
    const salon = await provisionSalon(request);
    try {
      await openSalonInSupportMode(page, salon);
      await page.goto('/notifications/automations');
      await page.getByRole('button', { name: 'Send a test of Booking confirmation' }).click();
      const dialog = page.getByRole('dialog', { name: 'Send a test: Booking confirmation' });
      await expect(dialog.getByText('Nothing will reach the phone yet')).toBeVisible();
      expect(await scan(page), 'test dialog').toEqual([]);

      await expect(dialog.getByRole('button', { name: 'Send test' })).toBeDisabled();
      await dialog.getByLabel('Mobile number').fill('123');
      await expect(dialog.getByRole('button', { name: 'Send test' })).toBeDisabled();
      await dialog.getByLabel('Mobile number').fill('not a number at all');
      await dialog.getByRole('button', { name: 'Send test' }).click();
      await expect(dialog.getByRole('alert')).toContainText(/valid mobile number/i);

      await dialog.getByLabel('Mobile number').fill('98765 43210');
      await dialog.getByRole('button', { name: 'Send test' }).click();
      // Accepted and queued. No delivery worker runs during the browser tests (CI starts only the API and the web app), so
      // the dialog keeps waiting; with a worker running it turns into "Test recorded". Delivery itself is covered in
      // automations.test.ts.
      await expect(dialog.getByText(/Waiting for the message to be sent|Test recorded/)).toBeVisible();
      await dialog.getByRole('button', { name: 'Close' }).first().click();

      // The test went through the same path as real messages, so the delivery log shows it.
      await page.goto('/notifications/logs');
      await expect(page.getByRole('row').filter({ hasText: /Booking confirmation/ }).first()).toBeVisible();

      await page.goto('/notifications/automations');
      // Wording is submitted to Meta automatically; the numbered form stays available for salons that do it by hand.
      await page.getByText('How to set up WhatsApp (2 values to paste)').click();
      await page.getByRole('button', { name: 'Show the wording in Meta’s format' }).click();
      const meta = page.getByRole('dialog', { name: 'Text for Meta: Booking confirmation' });
      await expect(meta.getByText(/^Hi \{\{1\}\}, your appointment at \{\{2\}\}/)).toBeVisible();
      await expect(meta.getByText('{{1}} → Meera')).toBeVisible();
      expect(await scan(page), 'Meta text dialog').toEqual([]);
    } finally {
      await salon.dispose();
    }
  });

  test('a new screen stays hidden from the salon owner until the developer releases it', async ({ page, request }) => {
    const salon = await provisionSalon(request);
    const platform = await apiAs(request, USERS.platform);
    try {
      await signInWith(page, salon.ownerEmail, SALON_PASSWORD);
      await expect(page).toHaveURL(/\/dashboard$/);
      await page.goto('/notifications/automations');
      await expect(page.getByRole('heading', { name: 'Automations is not ready yet' })).toBeVisible();
      await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Messages' }).click();
      await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Message templates' })).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Automations' })).toHaveCount(0);

      await platform.put('/platform/screens/automations', { status: 'live', note: null });
      await page.reload();
      await expect(page.getByRole('heading', { name: 'Automations' })).toBeVisible();
      await expect(page.getByRole('switch', { name: 'WhatsApp for Booking confirmation' })).toBeChecked();
    } finally {
      await platform.put('/platform/screens/automations', { status: 'development', note: null });
      await salon.dispose();
    }
  });
});

test.describe('Buttons that send a message', () => {
  test('a receptionist can send a booking’s confirmation again and a reminder now', async ({ page, request }) => {
    const booking = await arrangeBooking(await apiAs(request, USERS.rajkotReception), { branchName: 'Glow Rajkot', serviceName: 'Blow Dry', namePrefix: 'E2E Message' });
    await signInAs(page, USERS.rajkotReception, `/appointments/${booking.appointmentId}`);
    const drawer = page.getByRole('dialog');
    await drawer.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Send confirmation again' }).click();
    await expect(page.getByText('Confirmation queued')).toBeVisible();

    await drawer.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Send reminder now' }).click();
    await expect(page.getByText('Reminder queued')).toBeVisible();

    // Pressing it again straight away is refused politely instead of bothering the customer.
    await drawer.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Send confirmation again' }).click();
    await expect(page.getByText(/just sent/i)).toBeVisible();
  });

  test('a bill can be sent to the customer from the bill itself', async ({ page, request }) => {
    const owner = await apiAs(request, USERS.owner);
    const name = uniqueName('E2E Bill Message');
    const customer = await owner.post<{ id: string }>('/customers', { fullName: name, mobile: uniqueMobile(), marketingConsent: false });
    const branches = await owner.get<Array<{ id: string; name: string }>>('/branches');
    const bill = await owner.post<{ id: string }>('/billing/invoices', { branchId: branches[0]!.id, customerId: customer.id, lines: [{ type: 'custom', key: crypto.randomUUID(), description: 'Hair spa', unitPrice: 120000, quantity: 1 }] });

    await signInAs(page, USERS.owner, `/billing/bills/${bill.id}`);
    await page.getByRole('button', { name: 'Send bill' }).click();
    await expect(page.getByText('Bill queued')).toBeVisible();
  });
});
