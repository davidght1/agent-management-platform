import { qaNumericMetricEquals } from './desktop-qa-numeric.mjs';

const canonicalRows = [['SKU-A', 'Keyboard', 3], ['SKU-B', '<b>Mouse</b>', 0], ['SKU-C', 'כבל', 3]];
const stable = value => JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))));

/**
 * QA-only acceptance of the unchanged saved foreground inventory artifact.
 * The caller supplies the actual opaque Office Frame and native input actions.
 * This module creates no sessions, fixtures, source edits or provider evidence.
 */
export async function reviewInventory({ frame, fill, click, press, check, narrow, storage }) {
  const required = ['sku', 'item-name', 'quantity', 'save-item', 'inventory-search', 'inventory-error', 'inventory-body', 'inventory-count', 'inventory-units'];
  for (const id of required) await check(await frame.locator('#' + id).count() === 1, 'Inventory public control #' + id + ' exists exactly once');
  await check(await frame.locator('#inventory-body').evaluate(element => element.tagName === 'TBODY'), 'Inventory uses an actual table body for saved item rows');
  for (const [id, label] of [['sku', 'מק״ט'], ['item-name', 'שם פריט'], ['quantity', 'כמות'], ['inventory-search', 'חיפוש מלאי']]) {
    await check(await frame.getByLabel(label, { exact: true }).getAttribute('id') === id, 'Inventory ' + id + ' has exact accessible label ' + label);
    await check(await frame.locator('label[for="' + id + '"]').isVisible() && (await frame.locator('label[for="' + id + '"]').innerText()).trim() === label, 'Inventory ' + id + ' keeps its exact visible label outside the placeholder');
  }
  await check(await frame.locator('#save-item').evaluate(button => button.tagName === 'BUTTON' && button.type === 'submit' && !!button.form && ['sku', 'item-name', 'quantity'].every(id => button.form.contains(document.getElementById(id)))), 'Inventory save is a native submit button in the same form as all three fields');

  async function snapshot() {
    const [metrics, rows, error] = await Promise.all([
      Promise.all(['inventory-count', 'inventory-units'].map(async id => (await frame.locator('#' + id).innerText()).trim())),
      frame.locator('#inventory-body tr').evaluateAll(elements => elements.map(row => {
        const cells = Array.from(row.cells);
        const quantityCell = cells[2];
        const numericText = quantityCell?.querySelector('.qty')?.textContent.trim() ?? quantityCell?.firstChild?.textContent.trim() ?? '';
        let visible = !!(row.getBoundingClientRect().width && row.getBoundingClientRect().height);
        for (let current = row; current; current = current.parentElement) {
          const style = getComputedStyle(current);
          if (style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility) || Number(style.opacity) === 0) visible = false;
        }
        return { visible, cells: cells.map(cell => cell.textContent.trim()), sku: cells[0]?.textContent.trim(), name: cells[1]?.textContent.trim(), quantity: numericText, stockText: quantityCell?.textContent.trim() ?? '' };
      })),
      frame.locator('#inventory-error').evaluate(element => {
        let visible = !!(element.getBoundingClientRect().width && element.getBoundingClientRect().height);
        for (let current = element; current; current = current.parentElement) {
          const style = getComputedStyle(current);
          if (style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility) || Number(style.opacity) === 0) visible = false;
        }
        return { visible, text: element.textContent.trim() };
      }),
    ]);
    return { metrics, rows, error };
  }
  const rowsMatch = (actual, expected) => actual.rows.length === expected.length && actual.rows.every((row, index) => {
    const item = expected[index];
    return row.visible && row.cells.length === 3 && row.sku === item[0] && row.name === item[1] && qaNumericMetricEquals(row.quantity, item[2]);
  });
  const metricsMatch = (actual, count, units) => qaNumericMetricEquals(actual.metrics[0], count) && qaNumericMetricEquals(actual.metrics[1], units);
  const dataOnly = value => JSON.stringify({ metrics: value.metrics, rows: value.rows });
  const usefulError = value => value.error.visible && /[\p{L}\p{N}]/u.test(value.error.text);
  const noError = value => !value.error.visible || !value.error.text;
  async function settled(ready) {
    let actual;
    const deadline = Date.now() + 5000;
    let readySince;
    do {
      actual = await snapshot();
      if (ready(actual)) {
        readySince ??= Date.now();
        if (Date.now() - readySince >= 150) return actual;
      } else readySince = undefined;
      await new Promise(resolve => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    return actual;
  }
  async function fields(sku, name, quantity) {
    await fill('sku', sku);
    await fill('item-name', name);
    await fill('quantity', quantity);
  }
  async function save(sku, name, quantity, expected, units, label, enter = false) {
    await fields(sku, name, quantity);
    if (enter) await press('quantity', 'Enter'); else await click('save-item');
    const actual = await settled(value => rowsMatch(value, expected) && metricsMatch(value, expected.length, units) && noError(value));
    await check(rowsMatch(actual, expected), label + ': all saved rows retain exact SKU/name and complete finite quantity values');
    await check(metricsMatch(actual, expected.length, units), label + ': global item count and unit total are mathematically correct');
    await check(noError(actual), label + ': successful save clears stale visible validation');
    return actual;
  }

  const initial = await snapshot();
  await check(rowsMatch(initial, []) && metricsMatch(initial, 0, 0), 'Inventory begins with no saved rows and numeric zero item/unit metrics');
  await check(await frame.locator('#empty-state').isVisible() && /[\p{L}\p{N}]/u.test(await frame.locator('#empty-state').innerText()), 'Empty inventory has a visible explanatory state');

  const a = [['SKU-A', 'Keyboard', 3]];
  await save('  SKU-A  ', '  Keyboard  ', '3', a, 3, 'Native Enter adds the first item with trimmed SKU/name', true);
  await save('SKU-A', 'Keyboard revised', '7', [['SKU-A', 'Keyboard revised', 7]], 7, 'Existing trimmed SKU updates name/quantity without a duplicate');
  await save('  SKU-A ', 'Keyboard', '3', a, 3, 'Whitespace around an existing SKU selects the same saved record');
  await save('SKU-B', '<b>Mouse</b>', '0', canonicalRows.slice(0, 2), 3, 'Zero quantity and markup characters are valid literal saved data');
  await check(await frame.locator('#inventory-body b').count() === 0, 'Inventory literal markup creates no b element in the actual data table');
  const zero = (await snapshot()).rows.find(row => row.sku === 'SKU-B');
  await check(zero && /[\p{L}]/u.test(zero.stockText.replace(zero.quantity, '')), 'Zero quantity has an explicit visible zero-stock marker in its quantity cell');
  await save('SKU-C', 'כבל', '3', canonicalRows, 6, 'A third distinct item preserves all earlier saved data');

  const savedBeforeTyping = stable(await storage());
  const beforeTyping = dataOnly(await snapshot());
  await fields('UNSAVED', 'Never saved draft', '19');
  await check(stable(await storage()) === savedBeforeTyping && dataOnly(await snapshot()) === beforeTyping, 'Typing form values without Save neither mutates persistent storage nor saved rows/metrics');
  await fields('', '', '');

  const searches = [
    ['sku-a', [canonicalRows[0]], 'Case-insensitive search matches SKU'],
    ['kEyBoArD', [canonicalRows[0]], 'Case-insensitive search matches name'],
    ['כבל', [canonicalRows[2]], 'Search matches Hebrew item names'],
    ['<b>mouse</b>', [canonicalRows[1]], 'Search treats markup characters as literal name text'],
    ['NO-SUCH-ITEM', [], 'Unmatched search displays no saved rows'],
    ['', canonicalRows, 'Clearing search restores every saved item'],
  ];
  const beforeSearchStorage = stable(await storage());
  for (const [term, expected, label] of searches) {
    await fill('inventory-search', term);
    const actual = await settled(value => rowsMatch(value, expected) && metricsMatch(value, 3, 6));
    await check(rowsMatch(actual, expected), label + ': actual visible table rows match the query');
    await check(metricsMatch(actual, 3, 6), label + ': global item/unit metrics include every stored item regardless of search');
    await check(stable(await storage()) === beforeSearchStorage, label + ': searching does not rewrite persistent saved inventory');
    if (!expected.length) await check(await frame.locator('#empty-state').isVisible(), 'Unmatched inventory search exposes its empty-results explanation');
  }

  const invalids = [
    ['blank SKU', '', 'Invalid changed name', '9'],
    ['whitespace SKU', '   ', 'Invalid changed name', '9'],
    ['blank name', 'SKU-A', '', '9'],
    ['whitespace name', 'SKU-A', '   ', '9'],
    ['blank quantity', 'SKU-A', 'Invalid changed name', ''],
    ['negative quantity', 'SKU-A', 'Invalid changed name', '-1'],
    ['fractional quantity', 'SKU-A', 'Invalid changed name', '1.5'],
    ['subunit exponent quantity', 'SKU-A', 'Invalid changed name', '1e-3'],
    ['fractional rounding toward integer', 'SKU-A', 'Invalid changed name', '1.0000000000000001'],
    ['fractional rounding at large integer', 'SKU-A', 'Invalid changed name', '9007199254740990.1'],
    ['underflow toward zero', 'SKU-A', 'Invalid changed name', '1e-999'],
    ['negative underflow toward zero', 'SKU-A', 'Invalid changed name', '-1e-999'],
    ['unsafe integer', 'SKU-A', 'Invalid changed name', '9007199254740992'],
    ['overflowing exponent', 'SKU-A', 'Invalid changed name', '1e309'],
    ['400-digit overflowing quantity', 'SKU-A', 'Invalid changed name', '9'.repeat(400)],
  ];
  for (const [label, sku, name, quantity] of invalids) {
    await save('SKU-A', 'Keyboard', '3', canonicalRows, 6, 'Successful canonical upsert before invalid ' + label);
    const before = dataOnly(await snapshot());
    const beforeStorage = stable(await storage());
    await fields(sku, name, quantity);
    await check(stable(await storage()) === beforeStorage && dataOnly(await snapshot()) === before, 'Typing invalid ' + label + ' changes neither saved inventory nor persistent data');
    await click('save-item');
    const actual = await settled(usefulError);
    await check(usefulError(actual), 'Invalid ' + label + ' shows useful visible validation');
    await check(dataOnly(actual) === before && stable(await storage()) === beforeStorage, 'Invalid ' + label + ' is atomic: exact saved rows, metrics and storage stay unchanged');
  }

  // Browser number controls reject lexical nonnumbers before application code.
  // Drive the real control with native keys and record the actual retained value.
  const nativeLexicalObservations = [];
  for (const [label, text] of [['nonnumeric text', 'nope'], ['mixed numeric/text', '2abc'], ['Infinity text', 'Infinity'], ['whitespace quantity', '   ']]) {
    await save('SKU-A', 'Keyboard', '3', canonicalRows, 6, 'Successful canonical upsert before native ' + label);
    const before = dataOnly(await snapshot());
    const beforeStorage = stable(await storage());
    await fields('SKU-A', 'Invalid changed name', '');
    await click('quantity');
    for (const key of text) await press('quantity', key === ' ' ? 'Space' : key);
    const actualInput = await frame.locator('#quantity').inputValue();
    await check(stable(await storage()) === beforeStorage && dataOnly(await snapshot()) === before, 'Native typing ' + label + ' never saves or changes table/metrics', { supplied: text, retainedNativeInput: actualInput });
    nativeLexicalObservations.push({ supplied: text, retainedNativeInput: actualInput });
    if (/^\d+$/.test(actualInput) && Number(actualInput) >= 0) {
      // A number control can filter letters from 2abc and retain the valid 2.
      // Do not call this an application rejection of the original mixed text.
      await check(actualInput === '2' && text === '2abc', 'The real browser filters the mixed attempted text to the valid numeric prefix; no application-rejection claim is made', { supplied: text, retainedNativeInput: actualInput });
      continue;
    }
    await click('save-item');
    const actual = await settled(usefulError);
    await check(usefulError(actual), 'Native ' + label + ' produces useful validation for the actual empty/invalid retained number value');
    await check(dataOnly(actual) === before && stable(await storage()) === beforeStorage, 'Native ' + label + ' rejection preserves exact saved rows, metrics and storage');
  }

  const longName = 'LongInventoryName'.repeat(24);
  const withLong = [['SKU-A', longName, 3], ...canonicalRows.slice(1)];
  await save('SKU-A', longName, '3', withLong, 6, 'Long unbroken item names remain complete literal data');
  await narrow('Inventory long-name table at 375px remains usable with no document horizontal overflow');
  await check(await frame.locator('#inventory-body b').count() === 0, 'Long-name and earlier literal markup tests leave no generated user markup');

  // Validate the safe boundary with a total that remains exactly representable.
  await save('SKU-C', 'כבל', '0', [['SKU-A', longName, 3], canonicalRows[1], ['SKU-C', 'כבל', 0]], 3, 'Prepare a finite exact total for the safe-integer boundary');
  await save('SKU-A', 'Keyboard', '9007199254740991', [['SKU-A', 'Keyboard', 9007199254740991], canonicalRows[1], ['SKU-C', 'כבל', 0]], 9007199254740991, 'Maximum safe integer quantity remains finite and exact');
  await save('SKU-A', 'Keyboard', '3', [canonicalRows[0], canonicalRows[1], ['SKU-C', 'כבל', 0]], 3, 'Ordinary safe quantity replaces the boundary value');
  await save('SKU-C', 'כבל', '3', canonicalRows, 6, 'Canonical three-item inventory restored for persistence and restart review', true);
  await check(await frame.locator('#inventory-body b').count() === 0, 'Canonical literal item name remains escaped after all validations');
  return { kind: 'inventory', rows: canonicalRows, itemCount: 3, units: 6, invalidCases: invalids.length + nativeLexicalObservations.filter(item => !/^\d+$/.test(item.retainedNativeInput)).length, nativeLexicalObservations };
}
