/**
 * Counter end to end (RFC 0021): a manager makes a shop with a cash method; at the register a session opens with
 * the drawer's cash, a product is found, its quantity typed and sold, the cash prefilled and the sale confirmed,
 * then refunded with a reason; the session closes with the count. The register paired with a simulated device
 * bridge prints on its roll, opens its drawer for cash and reads its scale.
 */
import {
  simulatedDrawer,
  simulatedPrinter,
  simulatedScale,
  startBridge,
} from '@kosh/device-bridge';
import { expect, type Page, test } from '@playwright/test';

const PASSWORD = 'correct horse battery';

async function signIn(page: Page, login: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Login').fill(login);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Apps' })).toBeVisible();
}

/** The last sale under the totals — never the payment dialog's own figures while it closes. */
const sold = (page: Page) =>
  page.getByRole('complementary', { name: 'Total and payment' }).getByRole('status');

test('a shop, a session, a sale paid in cash, the session closed', async ({ page }) => {
  await signIn(page, 'dina'); // Counter manager
  await page.goto('/counter/a/counter.action_shops/new');
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('E2E Shop');
  const methods = page.getByRole('table', { name: 'methods' });
  await methods.locator('..').getByRole('button', { name: 'Add a line' }).click();
  await methods.locator('tbody tr').last().getByRole('textbox').first().fill('Cash');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/counter\.action_shops\/\d+$/);

  await page.goto('/counter/a/counter.action_register');
  const shopButton = page.getByRole('button', { name: 'E2E Shop' });
  // Several shops (another spec may add one): the register asks which first.
  await expect(shopButton.or(page.getByLabel('Cash in the drawer'))).toBeVisible();
  if (await shopButton.isVisible()) await shopButton.click();
  await page.getByLabel('Cash in the drawer').fill('1000');
  await page.getByRole('button', { name: 'Open the session' }).click();
  const search = page.getByRole('combobox', { name: 'Search or scan' });
  await expect(search).toBeVisible();
  await search.fill('Steel beam');
  await page
    .getByRole('button', { name: /Steel beam/ })
    .first()
    .click();
  await expect(page.getByRole('region', { name: 'Sale' })).toContainText('Steel beam');
  // Browse (F3): a family tile (the T-shirt template's variants) opens the chooser; the variant picked joins
  // the sale.
  await page.keyboard.press('F3');
  await page
    .getByRole('dialog', { name: 'Browse' })
    .getByRole('button', { name: /^T-shirt/ })
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /S \/ Red/ })
    .click();
  await expect(page.getByRole('region', { name: 'Sale' })).toContainText('T-shirt (S, Red)');
  // The quantity typed (weighed goods are sold the same way).
  await page.getByRole('textbox', { name: /Quantity of Steel beam/ }).fill('2');
  await page.getByRole('button', { name: 'Pay', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Cash').focus();
  await dialog.getByRole('button', { name: 'Confirm the sale' }).click();
  await expect(sold(page)).toContainText(/R\//);
  const soldAs = (await sold(page).textContent()) ?? '';
  // The sale taken back, with its reason: a negative sale in the same session.
  await page.getByLabel('Why it comes back').fill('Wrong item');
  // What is typed stays in the box typed into: the scan box does not take the focus back from it.
  await expect(page.getByLabel('Why it comes back')).toHaveValue('Wrong item');
  await expect(page.getByRole('combobox', { name: 'Search or scan' })).toHaveValue('');
  await page.getByRole('button', { name: 'Refund', exact: true }).click();
  await expect(sold(page)).toContainText(/-|−/);
  await expect(sold(page)).not.toHaveText(soldAs);

  await page.getByRole('button', { name: 'Close the session' }).click();
  const closing = page.getByRole('dialog');
  // The sale and its refund cancel out: the drawer holds the opening cash again (waited for, not read once).
  await expect(closing.getByText(/Cash expected in the drawer/)).toContainText(/1,?000/);
  await closing.getByLabel('Cash counted').fill('1000');
  await closing.getByRole('button', { name: 'Close the session' }).click();
  await expect(page.getByText(/closed: .* sold, difference/)).toBeVisible();
});

test('a sale rung up with the keyboard only: 2* before an item, + and −, F9, Enter (RFC 0040)', async ({
  page,
}) => {
  await signIn(page, 'dina');
  await page.goto('/counter/a/counter.action_register');
  const shopButton = page.getByRole('button', { name: 'E2E Shop' });
  // Several shops (another spec may add one): the register asks which first.
  await expect(shopButton.or(page.getByLabel('Cash in the drawer'))).toBeVisible();
  if (await shopButton.isVisible()) await shopButton.click();
  await page.getByLabel('Cash in the drawer').fill('300');
  await page.getByRole('button', { name: 'Open the session' }).click();
  const scan = page.getByRole('combobox', { name: 'Search or scan' });
  await expect(scan).toBeFocused();
  // Two of the first match: "2*" is kept as the quantity, the name finds the item, Enter adds it.
  await page.keyboard.type('2*steel beam');
  await expect(page.getByText('× 2')).toBeVisible();
  await expect(
    page.getByRole('listbox').or(page.getByRole('list', { name: 'Matches' })),
  ).toBeVisible();
  await page.keyboard.press('Enter');
  const quantity = page.getByRole('textbox', { name: /Quantity of Steel beam/ });
  await expect(quantity).toHaveValue('2');
  await expect(scan).toHaveValue('');
  // The same item again adds to its line; + and − act on the selected line.
  await page.keyboard.type('steel beam');
  await page.keyboard.press('Enter');
  await expect(quantity).toHaveValue('3');
  await page.keyboard.press('-');
  await expect(quantity).toHaveValue('2');
  await page.keyboard.press('+');
  await page.keyboard.press('+');
  await expect(quantity).toHaveValue('4');
  // "*1" sets the selected line's quantity.
  await page.keyboard.type('*1');
  await page.keyboard.press('Enter');
  await expect(quantity).toHaveValue('1');
  await expect(page.getByRole('row')).toHaveCount(2); // the header and one line
  // F9: the payment; the cash prefilled, Enter confirms.
  await page.keyboard.press('F9');
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Cash').focus();
  await page.keyboard.press('Enter');
  await expect(sold(page)).toContainText(/R\//);
  await expect(scan).toBeFocused();

  await page.getByRole('button', { name: 'Close the session' }).click();
  const closing = page.getByRole('dialog');
  await closing.getByLabel('Cash counted').fill('300');
  await closing.getByLabel('If it differs, why').fill('E2E');
  await closing.getByRole('button', { name: 'Close the session' }).click();
  await expect(page.getByText(/closed: .* sold, difference/)).toBeVisible();
});

test('the payment: Exact, then a note tapped, the change shown large, Enter confirms (RFC 0040 §4)', async ({
  page,
}) => {
  await signIn(page, 'dina');
  await page.goto('/counter/a/counter.action_register');
  const shopButton = page.getByRole('button', { name: 'E2E Shop' });
  // Several shops (another spec may add one): the register asks which first.
  await expect(shopButton.or(page.getByLabel('Cash in the drawer'))).toBeVisible();
  if (await shopButton.isVisible()) await shopButton.click();
  await page.getByLabel('Cash in the drawer').fill('100');
  await page.getByRole('button', { name: 'Open the session' }).click();
  const scan = page.getByRole('combobox', { name: 'Search or scan' });
  await expect(scan).toBeFocused();
  await page.keyboard.type('steel beam');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('textbox', { name: /Quantity of Steel beam/ })).toHaveValue('1');
  await page.keyboard.press('F9');
  const dialog = page.getByRole('dialog');
  const change = dialog.getByRole('status');
  // Exact: what is due, in cash, nothing to give back.
  await dialog.getByRole('button', { name: /^Exact/ }).click();
  await expect(change).toHaveText(/^0(\.00)?$/);
  // A 1,000 note on top: 1,000 to give back, and the cursor in the cash box.
  await dialog
    .getByRole('group', { name: 'Notes handed over' })
    .getByRole('button', { name: 'Add 1,000' })
    .click();
  await expect(change).toHaveText(/^1,000(\.00)?$/);
  await expect(dialog.getByLabel('Cash', { exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(sold(page)).toContainText(/Change to give: 1,000/);

  await page.getByRole('button', { name: 'Close the session' }).click();
  const closing = page.getByRole('dialog');
  await closing.getByLabel('Cash counted').fill('100');
  await closing.getByLabel('If it differs, why').fill('E2E');
  await closing.getByRole('button', { name: 'Close the session' }).click();
  await expect(page.getByText(/closed: .* sold, difference/)).toBeVisible();
});

test('hold (F7) and recall (Shift+F7), a price check (F6), the customer display follows the sale (RFC 0040 §4)', async ({
  page,
}) => {
  await signIn(page, 'dina');
  await page.goto('/counter/a/counter.action_register');
  const shopButton = page.getByRole('button', { name: 'E2E Shop' });
  // Several shops (another spec may add one): the register asks which first.
  await expect(shopButton.or(page.getByLabel('Cash in the drawer'))).toBeVisible();
  if (await shopButton.isVisible()) await shopButton.click();
  await page.getByLabel('Cash in the drawer').fill('100');
  await page.getByRole('button', { name: 'Open the session' }).click();
  const scan = page.getByRole('combobox', { name: 'Search or scan' });
  await expect(scan).toBeFocused();
  const sale = page.getByRole('region', { name: 'Sale' });
  await page.keyboard.type('steel beam');
  await page.keyboard.press('Enter');
  await expect(sale).toContainText('Steel beam');
  // Held: the sale is cleared for the next customer, and waits.
  await page.keyboard.press('F7');
  await expect(page.getByText(/Held: Held sale \d+/)).toBeVisible();
  await expect(sale).not.toContainText('Steel beam');
  await expect(scan).toBeFocused();
  // Brought back.
  await page.keyboard.press('Shift+F7');
  const heldList = page.getByRole('dialog', { name: 'Held sales' });
  await heldList
    .getByRole('button', { name: /Held sale \d+/ })
    .first()
    .click();
  await expect(sale).toContainText('Steel beam');
  await expect(page.getByText(/Back: Held sale \d+/)).toBeVisible();
  // A price check adds nothing.
  await page.keyboard.press('F6');
  const check = page.getByRole('dialog', { name: 'Price check' });
  await check.getByLabel('Item to check').fill('steel beam');
  await check.getByLabel('Item to check').press('Enter');
  await expect(check.getByRole('status', { name: 'Price' })).toContainText('Steel beam');
  // What the shop has of it, from its warehouse (pos_stock).
  await expect(check.getByRole('status', { name: 'Price' })).toContainText(/In stock: /);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('textbox', { name: /Quantity of Steel beam/ })).toHaveValue('1');

  // The customer display: a window that follows the register.
  const [display] = await Promise.all([
    page.context().waitForEvent('page'),
    page.getByRole('button', { name: 'Customer display' }).click(),
  ]);
  const screen = display.getByRole('main', { name: 'Customer display' });
  await expect(screen).toContainText('Steel beam', { timeout: 15_000 });
  await scan.focus();
  await page.keyboard.press('+');
  await expect(screen).toContainText('× 2', { timeout: 15_000 });
  await page.keyboard.press('F9');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Exact/ })
    .click();
  await expect(page.getByRole('dialog').getByLabel('Cash', { exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(sold(page)).toContainText(/R\//);
  await expect(screen).toContainText('Thank you!', { timeout: 15_000 });
  await display.close();

  await page.getByRole('button', { name: 'Close the session' }).click();
  const closing = page.getByRole('dialog');
  await closing.getByLabel('Cash counted').fill('100');
  await closing.getByLabel('If it differs, why').fill('E2E');
  await closing.getByRole('button', { name: 'Close the session' }).click();
  await expect(page.getByText(/closed: .* sold, difference/)).toBeVisible();
});

test('a manager sets a PIN; a cashier gets a discount and cash out with it, a wrong PIN said (RFC 0040 §6)', async ({
  page,
}) => {
  const openRegister = async (cash: string) => {
    await page.goto('/counter/a/counter.action_register');
    const shopButton = page.getByRole('button', { name: 'E2E Shop' });
    // Several shops (another spec may add one): the register asks which first.
    await expect(shopButton.or(page.getByLabel('Cash in the drawer'))).toBeVisible();
    if (await shopButton.isVisible()) await shopButton.click();
    await page.getByLabel('Cash in the drawer').fill(cash);
    await page.getByRole('button', { name: 'Open the session' }).click();
    await expect(page.getByRole('combobox', { name: 'Search or scan' })).toBeFocused();
  };
  const closeRegister = async () => {
    await page.getByRole('button', { name: 'Close the session' }).click();
    const closing = page.getByRole('dialog');
    await closing.getByLabel('Cash counted').fill('100');
    await closing.getByLabel('If it differs, why').fill('E2E');
    await closing.getByRole('button', { name: 'Close the session' }).click();
    await expect(page.getByText(/closed: .* sold, difference/)).toBeVisible();
  };
  // The manager sets their PIN at the register.
  await signIn(page, 'dina');
  await openRegister('100');
  await page.getByRole('button', { name: /my PIN/ }).click();
  await page.getByRole('dialog').getByLabel('New PIN').fill('2580');
  await page.getByRole('button', { name: 'Save the PIN' }).click();
  await expect(page.getByText('Your PIN is set.')).toBeVisible();
  await closeRegister();
  await page.context().clearCookies();

  // The cashier: a 10 % discount needs the manager.
  await signIn(page, 'karim');
  await openRegister('100');
  await page.keyboard.type('steel beam');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('textbox', { name: /Quantity of Steel beam/ })).toHaveValue('1');
  await page.keyboard.press('F5');
  const price = page.getByRole('dialog', { name: /Price of Steel beam/ });
  await price.getByLabel('Discount %').fill('10');
  await price.getByLabel('Why').fill('Dented');
  await price.getByLabel('Manager’s PIN').fill('1111');
  await price.getByRole('button', { name: 'Apply' }).click();
  await expect(price.getByRole('alert')).toContainText('2 tries left');
  await price.getByLabel('Manager’s PIN').fill('2580');
  await price.getByRole('button', { name: 'Apply' }).click();
  await expect(price).toBeHidden();
  await expect(page.getByRole('region', { name: 'Sale' })).toContainText('−10%');
  await page.keyboard.press('F9');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Exact/ })
    .click();
  await expect(page.getByRole('dialog').getByLabel('Cash', { exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(sold(page)).toContainText(/R\//);
  // Cash out of the drawer, allowed by the manager.
  await page.keyboard.press('F10');
  const cash = page.getByRole('dialog', { name: 'Cash in / out' });
  await cash.getByRole('button', { name: 'Cash out' }).first().click();
  await cash.getByLabel('Amount').fill('50');
  await cash.getByLabel('Why').fill('Milk supplier');
  await cash.getByLabel('Manager’s PIN').fill('2580');
  await cash.getByRole('button', { name: 'Cash out' }).last().click();
  await expect(page.getByText(/50 taken out of the drawer/)).toBeVisible();
  // A held sale nobody comes back for: voided with the reason and the manager's PIN.
  await page.getByRole('combobox', { name: 'Search or scan' }).focus();
  await page.keyboard.type('steel beam');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('textbox', { name: /Quantity of Steel beam/ })).toHaveValue('1');
  await page.keyboard.press('F7');
  await expect(page.getByText(/Held: Held sale \d+/)).toBeVisible();
  await page.keyboard.press('Shift+F7');
  const heldList = page.getByRole('dialog', { name: 'Held sales' });
  await heldList
    .getByRole('button', { name: /^Void Held sale \d+/ })
    .first()
    .click();
  await heldList.getByLabel('Why it is voided').fill('Customer left');
  await heldList.getByLabel('Manager’s PIN').fill('2580');
  await heldList.getByRole('button', { name: 'Void the held sale' }).click();
  await expect(page.getByText(/Voided: Held sale \d+/)).toBeVisible();
  await page.keyboard.press('Escape');
  await closeRegister();
});

test('part of a sale back, the X report, the Z report at the close (RFC 0040 §7)', async ({
  page,
}) => {
  await signIn(page, 'dina');
  await page.goto('/counter/a/counter.action_register');
  const shopButton = page.getByRole('button', { name: 'E2E Shop' });
  // Several shops (another spec may add one): the register asks which first.
  await expect(shopButton.or(page.getByLabel('Cash in the drawer'))).toBeVisible();
  if (await shopButton.isVisible()) await shopButton.click();
  await page.getByLabel('Cash in the drawer').fill('100');
  await page.getByRole('button', { name: 'Open the session' }).click();
  await expect(page.getByRole('combobox', { name: 'Search or scan' })).toBeFocused();
  await page.keyboard.type('3*steel beam');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('textbox', { name: /Quantity of Steel beam/ })).toHaveValue('3');
  await page.keyboard.press('F9');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Exact/ })
    .click();
  await expect(page.getByRole('dialog').getByLabel('Cash', { exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(sold(page)).toContainText(/R\//);
  // One of the three back, with the reason.
  await page.getByRole('button', { name: 'Return items' }).click();
  const back = page.getByRole('dialog', { name: /Items of .* back/ });
  await expect(back).toContainText('3 sold, 3 not returned yet');
  await back.getByLabel('Quantity of Steel beam back').fill('1');
  await back.getByLabel('Why it comes back').fill('Bent');
  await back.getByRole('button', { name: 'Take back and pay' }).click();
  await expect(back).toBeHidden();
  await expect(sold(page)).toContainText(/-|−/);
  // The X report: one sale, one return.
  await page.getByRole('button', { name: 'X report' }).click();
  const x = page.getByRole('dialog', { name: 'X report' });
  await expect(x.getByRole('definition').first()).toBeVisible();
  await expect(x).toContainText('1 sale');
  await expect(x).toContainText('1 return');
  await page.keyboard.press('Escape');
  // Closed: the Z report with the same figures.
  await page.getByRole('button', { name: 'Close the session' }).click();
  const closing = page.getByRole('dialog');
  await closing.getByLabel('Cash counted').fill('100');
  await closing.getByLabel('If it differs, why').fill('E2E');
  await closing.getByRole('button', { name: 'Close the session' }).click();
  const z = page.getByRole('region', { name: 'Z report' });
  await expect(z).toContainText('1 sale');
  await expect(z).toContainText('1 return');
  await expect(z.getByRole('button', { name: 'Print the report' })).toBeVisible();
});

test('budgets: a scan on screen within 50 ms, ready for the next sale within a second (RFC 0040 §8)', async ({
  page,
}) => {
  await signIn(page, 'dina');
  await page.goto('/counter/a/counter.action_register');
  const shopButton = page.getByRole('button', { name: 'E2E Shop' });
  // Several shops (another spec may add one): the register asks which first.
  await expect(shopButton.or(page.getByLabel('Cash in the drawer'))).toBeVisible();
  if (await shopButton.isVisible()) await shopButton.click();
  await page.getByLabel('Cash in the drawer').fill('100');
  await page.getByRole('button', { name: 'Open the session' }).click();
  const scan = page.getByRole('combobox', { name: 'Search or scan' });
  await expect(scan).toBeFocused();
  const code = await page.evaluate(async () => {
    const filter = encodeURIComponent(JSON.stringify({ name: 'Steel beam' }));
    const response = await fetch(`/api/v1/models/product.product?filter=${filter}&fields=code`, {
      credentials: 'include',
    });
    return ((await response.json()) as { items: { code: string }[] }).items[0]?.code ?? '';
  });
  expect(code).not.toBe('');
  await page.keyboard.type(code);
  // From the scanner's Enter to the line on screen, timed in the page.
  const ms = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const box = document.querySelector<HTMLInputElement>('[role="combobox"]');
        const shown = () => document.querySelector('input[aria-label^="Quantity of Steel beam"]');
        const start = performance.now();
        const watch = new MutationObserver(() => {
          if (shown() !== null) {
            watch.disconnect();
            resolve(performance.now() - start);
          }
        });
        watch.observe(document.body, { subtree: true, childList: true });
        box?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      }),
  );
  expect(ms).toBeLessThan(50);
  // Paid: the next customer can be scanned within a second.
  await page.keyboard.press('F9');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Exact/ })
    .click();
  await expect(page.getByRole('dialog').getByLabel('Cash', { exact: true })).toBeFocused();
  const paid = Date.now();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(scan).toBeFocused();
  await expect(page.getByRole('region', { name: 'Sale' })).not.toContainText('Steel beam');
  expect(Date.now() - paid).toBeLessThan(1_000);

  await page.getByRole('button', { name: 'Close the session' }).click();
  const closing = page.getByRole('dialog');
  await closing.getByLabel('Cash counted').fill('100');
  await closing.getByLabel('If it differs, why').fill('E2E');
  await closing.getByRole('button', { name: 'Close the session' }).click();
  await expect(page.getByText(/closed: .* sold, difference/)).toBeVisible();
});

test('a sale held without the network stays on the device and reaches the server once online (RFC 0040 §6)', async ({
  page,
}) => {
  await signIn(page, 'dina');
  await page.goto('/counter/a/counter.action_register');
  const shopButton = page.getByRole('button', { name: 'E2E Shop' });
  // Several shops (another spec may add one): the register asks which first.
  await expect(shopButton.or(page.getByLabel('Cash in the drawer'))).toBeVisible();
  if (await shopButton.isVisible()) await shopButton.click();
  await page.getByLabel('Cash in the drawer').fill('100');
  await page.getByRole('button', { name: 'Open the session' }).click();
  const scan = page.getByRole('combobox', { name: 'Search or scan' });
  await expect(scan).toBeFocused();
  const sale = page.getByRole('region', { name: 'Sale' });
  await page.keyboard.type('steel beam');
  await page.keyboard.press('Enter');
  await expect(sale).toContainText('Steel beam');
  // The line is down: held on this device, and brought back from it.
  await page.context().setOffline(true);
  await page.keyboard.press('F7');
  await expect(page.getByText(/Held on this device \(no network\)/)).toBeVisible();
  await expect(sale).not.toContainText('Steel beam');
  await page.keyboard.press('Shift+F7');
  const heldList = page.getByRole('dialog', { name: 'Held sales' });
  await heldList.getByRole('button', { name: /On this device/ }).click();
  await expect(sale).toContainText('Steel beam');
  // Held again offline, then the line comes back: the server takes it, and the device lets it go.
  await page.keyboard.press('F7');
  await expect(page.getByText(/Held on this device/)).toBeVisible();
  await page.context().setOffline(false);
  await page.keyboard.press('Shift+F7');
  await expect(heldList.getByRole('button', { name: /On this device/ })).toHaveCount(0, {
    timeout: 30_000,
  });
  await heldList
    .getByRole('button', { name: /Held sale \d+/ })
    .first()
    .click();
  await expect(sale).toContainText('Steel beam');
  await sale.getByRole('button', { name: /^Remove Steel beam/ }).click();
  await expect(sale).not.toContainText('Steel beam');

  await page.getByRole('button', { name: 'Close the session' }).click();
  const closing = page.getByRole('dialog');
  await closing.getByLabel('Cash counted').fill('100');
  await closing.getByLabel('If it differs, why').fill('E2E');
  await closing.getByRole('button', { name: 'Close the session' }).click();
  await expect(page.getByText(/closed: .* sold, difference/)).toBeVisible();
});

/** An EAN-13 label as a shop's scale prints it: prefix, item, value, check digit. */
function scaleLabel(prefix: string, item: string, value: string): string {
  const first = `${prefix}${item}${value}`;
  let sum = 0;
  for (let i = 0; i < first.length; i++) {
    const n = Number(first[first.length - 1 - i]);
    sum += i % 2 === 0 ? n * 3 : n;
  }
  return `${first}${(10 - (sum % 10)) % 10}`;
}

test('a label from the scale: the item by its code, its weight as the quantity (RFC 0040 §2)', async ({
  page,
}) => {
  await signIn(page, 'dina');
  await page.goto('/counter/a/counter.action_register');
  const shopButton = page.getByRole('button', { name: 'E2E Shop' });
  // Several shops (another spec may add one): the register asks which first.
  await expect(shopButton.or(page.getByLabel('Cash in the drawer'))).toBeVisible();
  if (await shopButton.isVisible()) await shopButton.click();
  await page.getByLabel('Cash in the drawer').fill('200');
  await page.getByRole('button', { name: 'Open the session' }).click();
  const scan = page.getByRole('combobox', { name: 'Search or scan' });
  await expect(scan).toBeFocused();
  // The item's code (P000nn): the scale is programmed with its number.
  const code = await page.evaluate(async () => {
    const filter = encodeURIComponent(JSON.stringify({ name: 'Steel beam' }));
    const response = await fetch(`/api/v1/models/product.product?filter=${filter}&fields=code`, {
      credentials: 'include',
    });
    return ((await response.json()) as { items: { code: string }[] }).items[0]?.code ?? '';
  });
  const item = code.replace(/\D/g, '').padStart(5, '0').slice(-5);
  // 742 grams, as weighed.
  await page.keyboard.type(scaleLabel('21', item, '00742'));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('textbox', { name: /Quantity of Steel beam/ })).toHaveValue('0.742');
  await expect(scan).toHaveValue('');
  // A label of an item nobody has: said, nothing added.
  await page.keyboard.type(scaleLabel('21', '99999', '00500'));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('99999');
  await expect(page.getByRole('row')).toHaveCount(2);

  await page.getByRole('button', { name: 'Close the session' }).click();
  const closing = page.getByRole('dialog');
  await closing.getByLabel('Cash counted').fill('200');
  await closing.getByLabel('If it differs, why').fill('E2E');
  await closing.getByRole('button', { name: 'Close the session' }).click();
  await expect(page.getByText(/closed: .* sold, difference/)).toBeVisible();
});

test('the customer of a sale is named at the till by what they say, and is on the sale', async ({
  page,
}) => {
  await signIn(page, 'dina');
  await page.goto('/contacts/a/contacts.action_partners/new');
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('E2E Till Customer');
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill('till.customer@example.com');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/contacts\.action_partners\/\d+$/);

  await page.goto('/counter/a/counter.action_register');
  const shopButton = page.getByRole('button', { name: 'E2E Shop' });
  // Several shops (another spec may add one): the register asks which first.
  await expect(shopButton.or(page.getByLabel('Cash in the drawer'))).toBeVisible();
  if (await shopButton.isVisible()) await shopButton.click();
  await page.getByLabel('Cash in the drawer').fill('500');
  await page.getByRole('button', { name: 'Open the session' }).click();
  const box = page.getByRole('textbox', { name: 'Customer of this sale' });
  await expect(box).toBeVisible();
  // Nobody has this: said in words, and the sale goes on without a customer.
  await box.fill('nobody@example.com');
  await page.getByRole('button', { name: 'Find', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('No contact has this');
  // Part of a name: the contacts to choose from; the one picked names the sale, then the box comes back.
  await box.fill('E2E Till');
  await box.press('Enter');
  const choices = page.getByRole('list', { name: 'Which customer?' });
  await choices.getByRole('button', { name: /E2E Till Customer/ }).click();
  await expect(page.getByRole('group', { name: 'Customer of this sale' })).toContainText(
    'E2E Till Customer',
  );
  await page
    .getByRole('group', { name: 'Customer of this sale' })
    .getByRole('button')
    .first()
    .click();
  // The address, however it is typed.
  await box.fill('Till.Customer@example.com');
  await box.press('Enter');
  const named = page.getByRole('group', { name: 'Customer of this sale' });
  await expect(named).toContainText('E2E Till Customer');

  await page.getByRole('combobox', { name: 'Search or scan' }).fill('Steel beam');
  await page
    .getByRole('button', { name: /Steel beam/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'Pay', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Cash').focus();
  await dialog.getByRole('button', { name: 'Confirm the sale' }).click();
  await expect(sold(page)).toContainText(/R\//);
  // The next sale starts without a customer.
  await expect(named).toHaveCount(0);
  await expect(box).toBeVisible();

  // The sale carries its customer.
  await page.goto('/counter/a/counter.action_orders');
  await expect(page.getByRole('row').nth(1)).toContainText('E2E Till Customer');

  await page.goto('/counter/a/counter.action_register');
  await page.getByRole('button', { name: 'Close the session' }).click();
  const closing = page.getByRole('dialog');
  await closing.getByLabel('Cash counted').fill('500');
  await closing.getByLabel('If it differs, why').fill('E2E');
  await closing.getByRole('button', { name: 'Close the session' }).click();
  await expect(page.getByText(/closed: .* sold, difference/)).toBeVisible();
});

test('a gift card typed at the till comes off the sale, by the server’s arithmetic', async ({
  page,
}) => {
  await signIn(page, 'dina');
  const csrf = await page.evaluate(() => localStorage.getItem('kosh.csrf'));
  const headers = { 'x-csrf-token': csrf ?? '' };
  const made = await page.request.post('/api/v1/models/loyalty.voucher', {
    headers,
    data: { entries: { create: [{ amount: '1' }] } },
  });
  expect(made.status(), await made.text()).toBe(201);
  const voucher = ((await made.json()) as { id: number }).id;
  const read = async (): Promise<{ code: string; balance: string }> =>
    (await (
      await page.request.get(`/api/v1/models/loyalty.voucher/${voucher}?fields=code,balance`)
    ).json()) as { code: string; balance: string };
  const { code } = await read();

  await page.goto('/counter/a/counter.action_register');
  const shopButton = page.getByRole('button', { name: 'E2E Shop' });
  // Several shops (another spec may add one): the register asks which first.
  await expect(shopButton.or(page.getByLabel('Cash in the drawer'))).toBeVisible();
  if (await shopButton.isVisible()) await shopButton.click();
  await page.getByLabel('Cash in the drawer').fill('500');
  await page.getByRole('button', { name: 'Open the session' }).click();
  await page.getByRole('combobox', { name: 'Search or scan' }).fill('Steel beam');
  await page
    .getByRole('button', { name: /Steel beam/ })
    .first()
    .click();
  // The server offers what may come off the sale; a code that is none is said in words.
  const offers = page.getByRole('form', { name: 'Promotions, points and gift cards' });
  const gift = offers.getByLabel('Gift card or wallet');
  await gift.fill('GC-NOPE');
  await offers.getByRole('button', { name: 'Apply' }).click();
  await expect(offers.getByRole('alert')).toContainText('No gift card or wallet has this code.');
  await gift.fill(code.toLowerCase());
  await gift.press('Enter');
  const off = page.getByRole('list', { name: 'Taken off the sale' });
  await expect(off).toContainText(`Gift card ${code}`);
  await expect(off).toContainText(/−1(.00)?$/);

  await page.getByRole('button', { name: 'Pay', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Cash').focus();
  await dialog.getByRole('button', { name: 'Confirm the sale' }).click();
  await expect(sold(page)).toContainText(/R\//);
  // The card paid its one taka, once.
  expect(Number((await read()).balance)).toBe(0);

  await page.getByRole('button', { name: 'Close the session' }).click();
  const closing = page.getByRole('dialog');
  const expected = (await closing.getByText(/Cash expected in the drawer/).textContent()) ?? '';
  await closing
    .getByLabel('Cash counted')
    .fill(expected.replace(/[^0-9.]/g, '').replace(/\.$/, ''));
  await closing.getByLabel('If it differs, why').fill('E2E');
  await closing.getByRole('button', { name: 'Close the session' }).click();
  await expect(page.getByText(/closed: .* sold, difference/)).toBeVisible();
});

test('a method paid through a provider: the till shows a code, the customer pays, the sale counts it once confirmed', async ({
  page,
}) => {
  await signIn(page, 'dina');
  const csrf = await page.evaluate(() => localStorage.getItem('kosh.csrf'));
  const headers = { 'x-csrf-token': csrf ?? '' };
  const list = async (model: string, fields: string, filter: unknown = {}) =>
    (
      (await (
        await page.request.get(
          `/api/v1/models/${model}?fields=${fields}&limit=50&filter=${encodeURIComponent(JSON.stringify(filter))}`,
        )
      ).json()) as { items: Record<string, unknown>[] }
    ).items;
  const post = async (url: string, data: Record<string, unknown>) => {
    const made = await page.request.post(url, { headers, data });
    expect(made.status(), `${url}: ${await made.text()}`).toBeLessThan(300);
    return (await made.json()) as { id: number };
  };
  // The test provider, and a method of the shop that is paid through it.
  const bank = (await list('account.journal', 'type')).find((j) => j['type'] === 'bank');
  const provider = await post('/api/v1/models/payment.provider', {
    name: `E2E wallet ${Date.now()}`,
    code: 'fake',
    journal: bank?.['id'],
  });
  const [shop] = await list('pos.shop', 'name', { name: 'E2E Shop' });
  const method = await post('/api/v1/models/pos.payment.method', {
    shop: shop?.['id'],
    name: 'E2E wallet',
    kind: 'mobile',
    sequence: 5,
    provider: provider.id,
    journal: bank?.['id'],
  });

  await page.goto('/counter/a/counter.action_register');
  const shopButton = page.getByRole('button', { name: 'E2E Shop' });
  // Several shops (another spec may add one): the register asks which first.
  await expect(shopButton.or(page.getByLabel('Cash in the drawer'))).toBeVisible();
  if (await shopButton.isVisible()) await shopButton.click();
  await page.getByLabel('Cash in the drawer').fill('500');
  await page.getByRole('button', { name: 'Open the session' }).click();
  await page.getByRole('combobox', { name: 'Search or scan' }).fill('Steel beam');
  await page
    .getByRole('button', { name: /Steel beam/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'Pay', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('E2E wallet').focus();
  await dialog.getByRole('button', { name: 'Ask to pay' }).click();
  // The code the customer scans; the sale waits for the provider.
  await expect(dialog.getByRole('img', { name: /Code to pay .* by E2E wallet/ })).toBeVisible();
  await expect(dialog.getByText('Waiting for the payment…')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Confirm the sale' })).toBeDisabled();
  // The customer, on the provider's page, with no session of ours.
  const [asked] = await list('payment.transaction', 'reference,state', { provider: provider.id });
  const paid = await page.request.post(
    `/api/v1/payment/fake/checkout/${String(asked?.['reference'])}?outcome=paid`,
    { headers: { 'content-type': 'application/x-www-form-urlencoded' }, data: '', maxRedirects: 0 },
  );
  expect(paid.status()).toBeLessThan(400);
  await expect(dialog.getByText(`Paid: ${String(asked?.['reference'])}`)).toBeVisible({
    timeout: 20_000,
  });
  await dialog.getByRole('button', { name: 'Confirm the sale' }).click();
  await expect(sold(page)).toContainText(/R\//);

  // The method goes away again, so the shop is as the other tests expect it.
  const archive = async (id: number) => {
    const archived = await page.request.patch(`/api/v1/models/pos.payment.method/${id}`, {
      headers,
      data: { active: false },
    });
    expect(archived.status(), await archived.text()).toBeLessThan(300);
  };
  await archive(method.id);

  // Step 5: a method whose request goes to the customer's phone — nothing to scan at the till.
  const byPhone = await post('/api/v1/models/pos.payment.method', {
    shop: shop?.['id'],
    name: 'E2E phone',
    kind: 'mobile',
    sequence: 6,
    provider: provider.id,
    journal: bank?.['id'],
    payWay: 'phone',
  });
  await page.reload();
  await page.getByRole('combobox', { name: 'Search or scan' }).fill('Steel beam');
  await page
    .getByRole('button', { name: /Steel beam/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'Pay', exact: true }).click();
  const second = page.getByRole('dialog');
  await second.getByLabel('E2E phone', { exact: true }).focus();
  // Without a number there is nobody to ask.
  await expect(second.getByRole('button', { name: 'Ask to pay' })).toBeDisabled();
  await second
    .getByLabel('The customer’s phone number, to pay by E2E phone')
    .fill('+880 1711-000111');
  await second.getByRole('button', { name: 'Ask to pay' }).click();
  await expect(second.getByText(/A request to pay .* was sent to \+880 1711-000111/)).toBeVisible();
  await expect(second.getByRole('img')).toHaveCount(0);
  await expect(second.getByRole('button', { name: 'Confirm the sale' })).toBeDisabled();
  // The customer accepts it on their phone.
  const [pushed] = await list('payment.transaction', 'reference,state', {
    provider: provider.id,
    state: 'pending',
  });
  const accepted = await page.request.post(
    `/api/v1/payment/fake/checkout/${String(pushed?.['reference'])}?outcome=paid`,
    { headers: { 'content-type': 'application/x-www-form-urlencoded' }, data: '', maxRedirects: 0 },
  );
  expect(accepted.status()).toBeLessThan(400);
  await expect(second.getByText(`Paid: ${String(pushed?.['reference'])}`)).toBeVisible({
    timeout: 20_000,
  });
  await second.getByRole('button', { name: 'Confirm the sale' }).click();
  await expect(sold(page)).toContainText(/R\//);
  await archive(byPhone.id);
  await page.getByRole('button', { name: 'Close the session' }).click();
  const closing = page.getByRole('dialog');
  const expected = (await closing.getByText(/Cash expected in the drawer/).textContent()) ?? '';
  await closing
    .getByLabel('Cash counted')
    .fill(expected.replace(/[^0-9.]/g, '').replace(/\.$/, ''));
  await closing.getByLabel('If it differs, why').fill('E2E');
  await closing.getByRole('button', { name: 'Close the session' }).click();
  await expect(page.getByText(/closed: .* sold, difference/)).toBeVisible();
});

test('the device bridge: paired once, a weight from the scale, the drawer for cash, the receipt on the roll (RFC 0041 item 10)', async ({
  page,
  baseURL,
}) => {
  // The bridge on "the till": simulated devices this test reads back.
  const printer = simulatedPrinter();
  const drawer = simulatedDrawer();
  const scale = simulatedScale();
  const bridge = await startBridge({
    devices: { printer, drawer, scale },
    origins: [new URL(baseURL ?? 'http://localhost:4174').origin],
    port: 0,
    pairingCode: '135790',
  });
  try {
    await signIn(page, 'dina');
    await page.goto('/counter/a/counter.action_register');
    const shopButton = page.getByRole('button', { name: 'E2E Shop' });
    await expect(shopButton.or(page.getByLabel('Cash in the drawer'))).toBeVisible();
    if (await shopButton.isVisible()) await shopButton.click();
    await page.getByLabel('Cash in the drawer').fill('500');
    await page.getByRole('button', { name: 'Open the session' }).click();

    // Paired with the code the bridge shows; a wrong one said in words.
    await page.getByRole('button', { name: /^Device bridge/ }).click();
    const pairing = page.getByRole('dialog', { name: 'Device bridge' });
    await pairing.getByLabel('Bridge address').fill(bridge.url);
    await pairing.getByLabel('Pairing code').fill('000000');
    await pairing.getByRole('button', { name: 'Pair' }).click();
    await expect(pairing.getByText('That is not the code the bridge shows.')).toBeVisible();
    await pairing.getByLabel('Pairing code').fill('135790');
    await pairing.getByRole('button', { name: 'Pair' }).click();
    const devices = pairing.getByRole('list', { name: 'Devices' });
    await expect(devices).toContainText('Simulated printer');
    await expect(devices).toContainText('Simulated scale');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Device bridge · on' })).toBeVisible();

    // F1: the selected line's quantity from the scale — refused while it moves, read once steady.
    const scan = page.getByRole('combobox', { name: 'Search or scan' });
    await scan.fill('Steel beam');
    await scan.press('Enter');
    const quantity = page.getByRole('textbox', { name: /Quantity of Steel beam/ });
    await expect(quantity).toHaveValue('1');
    await page.keyboard.press('F1');
    await expect(page.getByText(/Nothing on the scale/)).toBeVisible();
    scale.set({ kg: '1.250' });
    await page.getByRole('button', { name: /^Weigh/ }).click();
    await expect(quantity).toHaveValue('1.25');

    // Paid in cash: the drawer opens; the receipt printed with the button goes to the roll.
    await page.keyboard.press('F9');
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Cash').focus();
    await page.keyboard.press('Enter');
    await expect(sold(page)).toContainText(/R\//);
    await expect.poll(() => drawer.opened).toBe(1);
    // This shop's receipts are Mushak 6.3 receipts: they print from their template through the browser.
    const browserPrint = page.context().waitForEvent('page');
    await page.getByRole('button', { name: 'Print the receipt' }).click();
    await (await browserPrint).close();
    expect(printer.printed).toHaveLength(0);
    // The plain receipt goes to the roll.
    const [shop] = (
      (await (
        await page.request.get(
          `/api/v1/models/pos.shop?fields=name&filter=${encodeURIComponent(JSON.stringify({ name: 'E2E Shop' }))}`,
        )
      ).json()) as { items: { id: number }[] }
    ).items;
    const mushak = async (on: boolean) => {
      const csrf = await page.evaluate(() => localStorage.getItem('kosh.csrf'));
      const saved = await page.request.patch(`/api/v1/models/pos.shop/${shop?.id}`, {
        headers: { 'x-csrf-token': csrf ?? '' },
        data: { mushakReceipt: on },
      });
      expect(saved.status(), await saved.text()).toBeLessThan(300);
    };
    await mushak(false);
    await page.getByRole('button', { name: 'Print the receipt' }).click();
    await expect.poll(() => printer.printed.length).toBe(1);
    await mushak(true);
    const roll = Buffer.from(printer.printed[0] ?? new Uint8Array()).toString('latin1');
    expect(roll).toContain('Steel beam');
    expect(roll).toMatch(/TOTAL +[\d.]+/);
    expect(roll).toContain('Receipt R/');

    // Paired for good in this browser: still on after a reload.
    await page.reload();
    await expect(page.getByRole('button', { name: 'Device bridge · on' })).toBeVisible();
    await page.getByRole('button', { name: 'Close the session' }).click();
    const closing = page.getByRole('dialog');
    const expected = (await closing.getByText(/Cash expected in the drawer/).textContent()) ?? '';
    await closing
      .getByLabel('Cash counted')
      .fill(expected.replace(/[^0-9.]/g, '').replace(/\.$/, ''));
    await closing.getByLabel('If it differs, why').fill('E2E');
    await closing.getByRole('button', { name: 'Close the session' }).click();
    await expect(page.getByText(/closed: .* sold, difference/)).toBeVisible();
  } finally {
    await bridge.close();
  }
});
