import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { USERS, apiAs, arrangeBooking, signInAs, uniqueName, type Api } from './helpers';

// Memberships: plans with a member discount, free services and spend rewards, sold on the bill.

const code = () => `M${Date.now().toString(36).slice(-6).toUpperCase()}`;

async function serviceId(api: Api, name: string): Promise<string> {
  const services = await api.get<Array<{ id: string; name: string }>>('/services');
  return services.find((s) => s.name === name)!.id;
}

test.describe('Memberships', () => {
  test('the owner creates a plan with a discount, a free service and a spend reward', async ({ page }) => {
    const name = uniqueName('E2E Platinum');
    await signInAs(page, USERS.owner, '/services/memberships');
    await expect(page.getByRole('heading', { name: 'Memberships' })).toBeVisible();
    // The demo salon sells Gold.
    await expect(page.getByRole('heading', { name: 'Gold', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Create plan' }).first().click();
    const drawer = page.getByRole('dialog', { name: 'Create membership plan' });
    await drawer.getByLabel('Plan name').fill(name);
    await drawer.getByLabel('Short code').fill(code());
    await drawer.getByLabel('Lasts').selectOption({ label: '6 months' });
    await drawer.getByLabel('Price').fill('3000');
    await drawer.getByLabel('Discount on every service').fill('15');
    await drawer.getByLabel('Add a free service').selectOption({ label: 'Pedicure' });
    await drawer.getByRole('button', { name: 'Add a reward' }).click();
    await drawer.getByLabel('Reward 1: after spending').fill('8000');
    await drawer.getByLabel('Reward 1: free service').selectOption({ label: 'Head Massage' });
    await drawer.getByRole('button', { name: 'Create plan' }).click();
    await expect(page.getByText(`${name} created`)).toBeVisible();

    const card = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name }) });
    await expect(card.getByText('for 6 months')).toBeVisible();
    await expect(card.getByText('15% off every service')).toBeVisible();
    await expect(card.getByText('1 × Pedicure free')).toBeVisible();
    await expect(card.getByText(/Spend ₹8,000(\.00)?: 1 × Head Massage free/)).toBeVisible();

    const violations = (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).exclude('[data-sonner-toaster]').analyze()).violations;
    expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

    // Its member discount shows on the Offers page, changed only from the plan.
    await page.goto('/services/offers');
    const offer = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: `${name} member discount` }) });
    await expect(offer.getByText(`${name} membership`)).toBeVisible();
    await expect(offer.getByRole('link', { name: 'Change in Memberships' })).toBeVisible();
  });

  test('the front desk sells a membership on a bill; that bill already gets the member discount', async ({ page, request }) => {
    const owner = await apiAs(request, USERS.owner);
    const plan = uniqueName('E2E Member Club');
    await owner.post('/memberships/plans', { code: code(), name: plan, price: 200000, months: 12, discountBp: 1000, items: [{ serviceId: await serviceId(owner, 'Hair Spa'), quantity: 1 }] });

    const reception = await apiAs(request, USERS.rajkotReception);
    const booking = await arrangeBooking(reception, { branchName: 'Glow Rajkot', serviceName: 'Haircut (Women)' });
    for (const status of ['checked_in', 'in_service', 'completed']) await reception.post(`/appointments/${booking.appointmentId}/status`, { status, notifyCustomer: false });

    await signInAs(page, USERS.rajkotReception, `/billing/new?appointmentId=${booking.appointmentId}`);
    await expect(page.getByText('Haircut (Women)').first()).toBeVisible();
    await page.getByRole('button', { name: 'Sell membership' }).click();
    const sell = page.getByRole('dialog', { name: 'Sell a membership' });
    await sell.getByRole('listitem').filter({ hasText: plan }).getByRole('button', { name: 'Add to bill' }).click();
    await expect(page.getByText(`Membership: ${plan}`)).toBeVisible();
    // The member discount is picked by itself for the haircut on the same bill.
    await expect(page.getByText(new RegExp(`“${plan} member discount” applied`))).toBeVisible();
    await page.getByRole('button', { name: 'Create bill and take payment' }).click();
    await expect(page).toHaveURL(/\/billing\/bills\/[0-9a-f-]{36}/);

    // The customer is now a member: the card shows the discount and the free service.
    await page.goto(`/customers/${booking.customerId}`);
    const member = page.getByRole('region', { name: `${plan} membership` });
    await expect(member.getByText(`${plan} member`)).toBeVisible();
    await expect(member.getByText('10% off services, applied by itself')).toBeVisible();
    await expect(member.getByText('Free: 1 × Hair Spa')).toBeVisible();

    // A second membership is not offered while this one has months to run.
    await page.goto(`/billing/new?customerId=${booking.customerId}`);
    await page.getByRole('button', { name: 'Sell membership' }).click();
    await expect(page.getByRole('dialog', { name: 'Sell a membership' }).getByText(/A renewal can be sold from/)).toBeVisible();
  });
});
