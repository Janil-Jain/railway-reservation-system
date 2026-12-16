import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DATABASE_URL } from './env.js';

const travelDate = () =>
  new Date(Date.now() + 10 * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

async function register(page: Page) {
  await page.goto('/register');
  await page.getByLabel('Full name').fill('Asha Rao');
  await page
    .getByLabel('Email')
    .fill(`e2e-${String(Date.now())}-${String(Math.random()).slice(2, 8)}@example.com`);
  await page.getByLabel(/Password/).fill('e2e password 123');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}

async function holdSeats(page: Page, passengers: string[]) {
  await page.goto('/');
  await page.getByLabel('From', { exact: true }).fill('NDLS');
  await page.getByLabel('To', { exact: true }).fill('BSB');
  await page.getByLabel(/Travel date/).fill(travelDate());
  await page.getByRole('button', { name: 'Find trains' }).click();
  await expect(page.getByText('Shiv Ganga Express')).toBeVisible();
  await page.getByRole('link', { name: /Book AC 3-tier/ }).click();

  for (const [i, name] of passengers.entries()) {
    if (i > 0) await page.getByRole('button', { name: 'Add passenger' }).click();
    const row = page.getByRole('group', { name: `Passenger ${String(i + 1)}` });
    await row.getByLabel(/full name/).fill(name);
    await row.getByLabel('Age').fill(String(30 + i));
    await row.getByLabel('Gender').selectOption('F');
  }
  await page.getByRole('button', { name: 'Hold seats' }).click();
  await expect(page.getByRole('heading', { name: 'Pay to confirm your seats' })).toBeVisible();
  await expect(page.getByRole('timer')).toHaveText(/^(10|9):\d\d$/);
}

test('search, hold, pay, confirm, then cancel one passenger', async ({ page }) => {
  await register(page);
  await holdSeats(page, ['Asha Rao', 'Meera Rao']);
  await expect(page.getByText('Seats held, awaiting payment')).toBeVisible();

  await page.getByRole('button', { name: /^Pay ₹/ }).click();
  await expect(page.getByRole('heading', { name: 'Test payment gateway' })).toBeVisible();
  await page.getByRole('button', { name: /^Pay/ }).click();

  // The worker settles the payment; the page polls until the booking is confirmed.
  await expect(page.getByText(/^Booking confirmed\./)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('heading', { name: 'NDLS to BSB' })).toBeVisible();
  const pnr = (await page.locator('.ticket-stub .pnr').textContent()) ?? '';
  expect(pnr).toMatch(/^\d{10}$/);
  await expect(page.getByRole('cell', { name: /^Coach B\d+, berth \d+, / })).toHaveCount(2);

  await page.getByRole('link', { name: 'My bookings' }).click();
  await expect(page.getByRole('link', { name: new RegExp(pnr) })).toContainText('Confirmed');
  await page.getByRole('link', { name: new RegExp(pnr) }).click();

  await page.getByRole('checkbox', { name: 'Meera Rao' }).check();
  await page.getByRole('button', { name: 'Cancel selected passengers' }).click();
  await page.getByRole('button', { name: 'Confirm cancelling 1 passenger' }).click();
  await expect(page.getByText('Partly cancelled')).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: 'Cancellation' })).toBeVisible();
  await expect(page.getByRole('row', { name: /Meera Rao/ })).toContainText('Cancelled');
});

test('a declined payment leaves the seats held so the customer can pay again', async ({ page }) => {
  await register(page);
  await holdSeats(page, ['Ravi Kumar']);
  await page.getByRole('button', { name: /^Pay ₹/ }).click();
  await page.getByRole('button', { name: 'Decline payment' }).click();
  await expect(page.getByText(/payment was declined/)).toBeVisible();
  await expect(page.getByText('Seats held, awaiting payment')).toBeVisible();

  await page.getByRole('button', { name: /^Pay ₹/ }).click();
  await page.getByRole('button', { name: /^Pay/ }).click();
  await expect(page.getByText(/^Booking confirmed\./)).toBeVisible({ timeout: 20_000 });
});

test('an expired hold releases the seats and can no longer be paid', async ({ page }) => {
  await register(page);
  await holdSeats(page, ['Kiran Shah']);
  const pnr = page.url().split('/').pop() ?? '';

  // Time travel: move this booking's hold into the past (database clock decides expiry).
  const db = new pg.Client({ connectionString: E2E_DATABASE_URL });
  await db.connect();
  await db.query(
    `WITH b AS (UPDATE bookings SET hold_expires_at = now() - interval '1 second'
                WHERE pnr = $1 RETURNING id)
     UPDATE seat_allocations SET expires_at = now() - interval '1 second'
     WHERE booking_id IN (SELECT id FROM b)`,
    [pnr],
  );
  await db.end();

  await page.reload();
  await expect(page.getByText(/seat hold ran out/)).toBeVisible();
  // The hold-expiry sweeper runs every 15 s; the page re-checks and shows the release.
  await expect(page.getByText('These seats were released and nothing was charged.')).toBeVisible({
    timeout: 35_000,
  });
  await expect(page.getByRole('button', { name: /^Pay ₹/ })).toHaveCount(0);
});
