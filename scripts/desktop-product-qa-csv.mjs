const header = 'name,quantity,unit_price';
const canonicalInput = header + '\r\n"USB, cable",2,12.50\r\n"""quoted"" pen",3,1.20\r\nמקלדת,1,80.00\r\n';
const canonicalRows = [['USB, cable', 2, 12.5, 25], ['"quoted" pen', 3, 1.2, 3.6], ['מקלדת', 1, 80, 80]];
const normalizeNewlines = text => text.replace(/\r\n?/g, '\n');
const numericEqual = qaNumericMetricEquals;

/**
 * Review an actual saved CSV product through its public controls. All mutations
 * use the caller's native, receipt-recorded actions; this module opens no session
 * and does not alter generated source, storage, providers, or app fixtures.
 */
export async function reviewCsvNative({ frame, fill, click, check, narrow }) {
  const required = ['csv-input', 'analyze-csv', 'csv-error', 'data-row-count', 'total-quantity', 'total-value', 'analysis-body'];
  for (const id of required) await check(await frame.locator('#' + id).count() === 1, 'CSV public control #' + id + ' exists exactly once');
  await check(await frame.locator('#analysis-body').evaluate(element => element.tagName === 'TBODY'), 'CSV analysis-body is the real table body');

  async function analyze(input) {
    await fill('csv-input', input);
    const entered = await frame.locator('#csv-input').inputValue();
    await check(entered === normalizeNewlines(input), 'Native textarea retains the supplied CSV text with browser newline normalization only');
    await click('analyze-csv');
    return entered;
  }

  async function snapshot() {
    const [metrics, rows, error] = await Promise.all([
      Promise.all(['data-row-count', 'total-quantity', 'total-value'].map(async id => (await frame.locator('#' + id).innerText()).trim())),
      frame.locator('#analysis-body tr').evaluateAll(elements => elements.map(row => {
        let visible = !!(row.getBoundingClientRect().width && row.getBoundingClientRect().height);
        for (let current = row; current; current = current.parentElement) {
          const style = getComputedStyle(current);
          if (style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility) || Number(style.opacity) === 0) visible = false;
        }
        return { visible, cells: Array.from(row.cells, cell => cell.innerText.trim()) };
      })),
      frame.locator('#csv-error').evaluate(element => {
        let visible = !!(element.getBoundingClientRect().width && element.getBoundingClientRect().height);
        for (let current = element; current; current = current.parentElement) {
          const style = getComputedStyle(current);
          if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) visible = false;
        }
        return { text: element.textContent.trim(), visible };
      }),
    ]);
    return { metrics, rows, error };
  }

  function metricsMatch(actual, rows, quantity, value) {
    return numericEqual(actual.metrics[0], rows.length) && numericEqual(actual.metrics[1], quantity) && qaTwoDecimalMetricEquals(actual.metrics[2], value);
  }
  function rowsMatch(actual, expectedRows) {
    return actual.rows.length === expectedRows.length && actual.rows.every((row, index) => {
      const expected = expectedRows[index];
      return row.visible && row.cells.length === 4 && row.cells[0] === expected[0]
        && row.cells.slice(1).every((cell, numberIndex) => numericEqual(cell, expected[numberIndex + 1]));
    });
  }
  const noVisibleError = actual => !actual.error.visible || !actual.error.text;
  const clearedMetrics = actual => actual.metrics.every(metric => metric === '' || metric === '—' || numericEqual(metric, 0));
  const hasVisibleError = actual => actual.error.visible && /[\p{L}\p{N}]/u.test(actual.error.text);

  async function settledSnapshot(ready) {
    const deadline = Date.now() + 5000;
    let actual;
    let readySince = null;
    do {
      actual = await snapshot();
      if (ready(actual)) {
        readySince ??= Date.now();
        if (Date.now() - readySince >= 150) return actual;
      } else readySince = null;
      await new Promise(resolve => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    return actual;
  }

  async function successful(input, expectedRows, quantity, value, label) {
    await analyze(input);
    const actual = await settledSnapshot(state => metricsMatch(state, expectedRows, quantity, value) && rowsMatch(state, expectedRows) && noVisibleError(state));
    await check(metricsMatch(actual, expectedRows, quantity, value), label + ': finite numeric row/quantity metrics and exact two-decimal total value');
    await check(rowsMatch(actual, expectedRows), label + ': every actual visible data row has the correct name, quantity, unit price and line value');
    await check(noVisibleError(actual), label + ': successful analysis clears every visible stale error');
  }

  await successful(canonicalInput, canonicalRows, 6, '108.60', 'Quoted commas, doubled quotes, Hebrew and CRLF input');
  await click('analyze-csv');
  const reanalyzed = await settledSnapshot(state => rowsMatch(state, canonicalRows) && metricsMatch(state, canonicalRows, 6, '108.60') && noVisibleError(state));
  await check(rowsMatch(reanalyzed, canonicalRows) && metricsMatch(reanalyzed, canonicalRows, 6, '108.60')
    && noVisibleError(reanalyzed), 'Reanalyzing replaces results without duplicate rows, changed cells/totals or stale errors');

  await successful(normalizeNewlines(canonicalInput).trimEnd(), canonicalRows, 6, '108.60', 'LF input retains its final row without a final newline');
  await successful(canonicalInput + '\r\n\r\n', canonicalRows, 6, '108.60', 'Optional trailing blank CRLF lines do not add data rows');
  await successful(header + '\nRepeat,1,2\nRepeat,1,2', [['Repeat', 1, 2, 2], ['Repeat', 1, 2, 2]], 2, '4.00', 'Genuine duplicate input records remain two separate data rows');

  const finiteLarge = '1' + '0'.repeat(308);
  const nonfiniteLarge = '9'.repeat(400);
  const invalids = [
    ['missing required header', 'name,qty,unit_price\nBroken,2,3'],
    ['unclosed quoted field', header + '\n"Broken,2,3'],
    ['blank quantity', header + '\nBroken,,3'],
    ['blank price', header + '\nBroken,2,'],
    ['whitespace quantity', header + '\nBroken,   ,3'],
    ['whitespace price', header + '\nBroken,2,   '],
    ['nonnumeric quantity', header + '\nBroken,nope,3'],
    ['nonnumeric price', header + '\nBroken,2,nope'],
    ['mixed numeric-text quantity', header + '\nBroken,2abc,3'],
    ['mixed numeric-text price', header + '\nBroken,2,3abc'],
    ['negative quantity', header + '\nBroken,-1,3'],
    ['fractional quantity', header + '\nBroken,1.5,3'],
    ['negative price', header + '\nBroken,2,-3'],
    ['Infinity quantity', header + '\nBroken,Infinity,3'],
    ['Infinity price', header + '\nBroken,2,Infinity'],
    ['400-digit nonfinite quantity', header + '\nBroken,' + nonfiniteLarge + ',3'],
    ['400-digit nonfinite price', header + '\nBroken,2,' + nonfiniteLarge],
    ['mixed valid and invalid records', header + '\nGood,2,5\nBroken,nope,3'],
    ['finite multiplication overflow', header + '\nBroken,' + finiteLarge + ',2'],
    ['finite line values overflowing their sum', header + '\nFirst,1,' + finiteLarge + '\nSecond,1,' + finiteLarge],
    ['finite quantities overflowing their sum', header + '\nFirst,' + finiteLarge + ',0\nSecond,' + finiteLarge + ',0'],
    ['empty input', ''],
  ];
  for (const [label, input] of invalids) {
    // A fresh successful result before EVERY rejection exposes stale/partial
    // success, even when an earlier error already emptied the dashboard.
    await successful(header + '\nSeed,2,5', [['Seed', 2, 5, 10]], 2, '10.00', 'Successful seed before ' + label);
    const entered = await analyze(input);
    const actual = await settledSnapshot(state => hasVisibleError(state) && state.rows.length === 0 && clearedMetrics(state));
    await check(hasVisibleError(actual), 'Invalid ' + label + ' exposes a visible textual validation error');
    await check(actual.rows.length === 0 && clearedMetrics(actual), 'Invalid ' + label + ' clears all prior rows and every successful metric without partial output');
    await check(await frame.locator('#csv-input').inputValue() === entered, 'Invalid ' + label + ' preserves the actual entered CSV for correction');
  }

  await successful(header + '\nZero,0,0', [['Zero', 0, 0, 0]], 0, '0.00', 'Zero quantity and zero price are valid after a failure');
  await successful(header, [], 0, '0.00', 'Header-only input is a valid empty dataset');
  await successful(header + '\n<b>literal</b>,2,1.25', [['<b>literal</b>', 2, 1.25, 2.5]], 2, '2.50', 'Markup characters remain literal name text');
  await check(await frame.locator('#analysis-body b').count() === 0, 'Literal name markup creates no b element inside generated data rows');

  const longName = 'InventoryReport'.repeat(24);
  await successful(header + '\n' + longName + ',2,1.25', [[longName, 2, 1.25, 2.5]], 2, '2.50', 'Long valid names retain their complete text and real totals');
  await narrow('CSV long-name table at 375px uses contained scrolling without document overflow');
  await successful(canonicalInput, canonicalRows, 6, '108.60', 'Canonical CSV restored for persistence and restart review');
  return { kind: 'csv', input: canonicalInput, rows: 3, quantity: 6, value: '108.60' };
}
import { qaNumericMetricEquals, qaTwoDecimalMetricEquals } from './desktop-qa-numeric.mjs';

