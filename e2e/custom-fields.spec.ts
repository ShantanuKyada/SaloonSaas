import { expect, test } from '@playwright/test';
import { apiWith, farDate, provisionSalon, SALON_PASSWORD, signInWith, uniqueMobile } from './helpers';

// A business's own fields (Settings → Custom fields), on a clinic of its own so the demo salon's forms stay as the
// other tests expect them: defined by the owner, asked on the patient form and when booking, and shown afterwards.

test('a clinic adds its own fields, and they are asked on the patient form and when booking', async ({ page, request }) => {
  const salon = await provisionSalon(request, { industry: 'clinic' });
  try {
    // Something to book: one treatment and one practitioner who does it.
    const owner = await apiWith(request, salon.ownerEmail, SALON_PASSWORD);
    const category = await owner.post<{ id: string }>('/service-categories', { name: 'General' });
    const service = await owner.post<{ id: string }>('/services', { categoryId: category.id, code: 'CONS', name: 'Consultation', price: 50000, durationMinutes: 30 });
    const staff = await owner.post<{ id: string }>('/staff', { branchId: salon.branchId, employeeCode: 'D001', fullName: 'Dr Asha Mehta', displayName: 'Asha' });
    await owner.put(`/staff/${staff.id}/services`, { services: [{ serviceId: service.id, isActive: true }] });

    await signInWith(page, salon.ownerEmail, SALON_PASSWORD);
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto('/settings?tab=fields');

    // Patient fields: a required long answer and a list, then the list moved to the top.
    const addField = async (which: 0 | 1, label: string, kind: string, opts: { choices?: string; required?: boolean } = {}) => {
      await page.getByRole('button', { name: 'Add field' }).nth(which).click();
      const dialog = page.getByRole('dialog', { name: 'Add field' });
      await dialog.getByLabel('Label').fill(label);
      await dialog.getByLabel('Kind of answer').selectOption({ label: kind });
      if (opts.choices) await dialog.getByLabel('Choices').fill(opts.choices);
      if (opts.required) await dialog.getByRole('switch', { name: /^Required/ }).click();
      await dialog.getByRole('button', { name: 'Add field' }).click();
      await expect(page.getByText(`“${label}” added`)).toBeVisible();
    };
    await addField(0, 'Allergies', 'Long answer', { required: true });
    await addField(0, 'Blood group', 'Pick one from a list', { choices: 'A+\nB+\nO+' });
    const patientFields = page.getByRole('list', { name: 'Patient fields' });
    await page.getByRole('button', { name: 'Move “Blood group” up' }).click();
    await expect(patientFields.getByRole('listitem').first()).toContainText('Blood group');
    await expect(patientFields.getByRole('listitem').nth(1)).toContainText('Required');
    await addField(1, 'Referred by', 'Short answer', { required: true });
    await expect(page.getByRole('list', { name: 'Appointment fields' })).toContainText('Referred by');

    // The patient form asks them, and will not save without the required one.
    await page.goto('/customers');
    await page.getByRole('button', { name: 'Add customer' }).first().click();
    const form = page.getByRole('dialog', { name: 'Add customer' });
    await form.getByLabel('Full name').fill('Meera Patel');
    await form.getByLabel('Mobile number').fill(uniqueMobile());
    await form.getByLabel('Blood group').selectOption('O+');
    await form.getByRole('button', { name: 'Add customer' }).click();
    await expect(form.getByText('Allergies is required.')).toBeVisible();
    await form.getByLabel('Allergies').fill('Penicillin');
    await form.getByRole('button', { name: 'Add customer' }).click();
    await expect(page.getByText('Meera Patel added')).toBeVisible();

    // The answers are on the patient's page.
    await page.getByRole('row').filter({ hasText: 'Meera Patel' }).click();
    await expect(page).toHaveURL(/\/customers\/[0-9a-f-]{36}$/);
    await expect(page.getByText('Penicillin')).toBeVisible();
    await expect(page.getByText('O+', { exact: true })).toBeVisible();

    // Booking asks the appointment field before it confirms.
    await page.getByRole('button', { name: 'Book appointment' }).click();
    const drawer = page.getByRole('dialog', { name: 'New appointment' });
    await drawer.getByRole('button', { name: /Consultation/ }).first().click();
    await drawer.getByLabel('Date').fill(farDate());
    const times = drawer.getByRole('listbox', { name: 'Available start times' });
    await times.getByRole('option').first().click();
    await expect(times.getByRole('option', { selected: true })).toBeVisible();
    await drawer.getByRole('button', { name: 'Confirm booking' }).click();
    await expect(drawer.getByText('Referred by is required.')).toBeVisible();
    await drawer.getByLabel('Referred by').fill('Dr Shah');
    await drawer.getByRole('button', { name: 'Confirm booking' }).click();
    await expect(page.getByText(/^Booked Meera/)).toBeVisible();

    // The appointment shows the answer, and it can be changed there.
    await page.getByRole('button', { name: 'View' }).click();
    const booking = page.getByRole('dialog', { name: /^Booking / });
    await expect(booking).toContainText('Referred by');
    await expect(booking).toContainText('Dr Shah');
    await booking.getByRole('button', { name: 'Edit' }).click();
    const details = page.getByRole('dialog', { name: 'Booking details' });
    await details.getByLabel('Referred by').fill('Self');
    await details.getByRole('button', { name: 'Save details' }).click();
    await expect(page.getByText('Details saved')).toBeVisible();
    await expect(booking).toContainText('Self');

    // Archived: off the form, answers kept.
    await page.goto('/settings?tab=fields');
    await page.getByRole('button', { name: 'Archive “Allergies”' }).click();
    await page.getByRole('button', { name: 'Archive field' }).click();
    await expect(page.getByText('“Allergies” archived')).toBeVisible();
    await expect(page.getByText('Archived (1)')).toBeVisible();
    await page.goBack();
    await page.goBack();
    await expect(page.getByText('Penicillin')).toBeVisible();
  } finally {
    await salon.dispose();
  }
});
