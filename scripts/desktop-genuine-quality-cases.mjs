// Owner-defined acceptance contracts. No implementation HTML/code is supplied to
// the model; these assertions run independently after its own browser checks.
export const genuineQualityCases = {
  counter: {
    title: 'Genuine counter — independent owner acceptance',
    goal: 'Build a complete accessible standalone counter in index.html. All CSS/JS inline, no dependencies/network. #count visibly starts at 0. Button #increment labelled Increment increases it by one on every click. Save using write_file, then run check_html with a real click and an assertion of the resulting count. Inspect failures, repair and recheck. Do not merely claim completion.',
    focus: 'increment',
    async accept({ frame, check, click }) {
      check((await frame.locator('#count').innerText()).trim() === '0', 'Counter starts at zero');
      await click('#increment');
      check((await frame.locator('#count').innerText()).trim() === '1', 'First real click increments to one');
      await click('#increment');
      check((await frame.locator('#count').innerText()).trim() === '2', 'Second real click increments to two');
    },
  },
  taskboard: {
    title: 'Genuine task board — independent owner acceptance',
    goal: 'Design and build a polished accessible standalone task board in index.html, inline CSS/JS only, no network/dependencies. Start with an empty board and no demo tasks. Requirements: labelled #task-input and button #add-task add trimmed nonempty task titles. #task-list contains li rows, each with .task-title text, checkbox .task-complete and button .task-delete. #filter is a select with values all, active, completed. #remaining-count contains only the integer number of incomplete tasks (place descriptive labels outside it). Prevent blank/whitespace tasks. User input must render as literal text, never executable HTML. Tasks, completion and deletion persist after reload using localStorage. Support Hebrew and English. Save with write_file then verify using check_html with actual interactions/assertions; repair actual failures. No implementation source is supplied.',
    focus: 'add-task',
    async accept({ getFrame, check, click, reload }) {
      let frame = await getFrame();
      const rows = () => frame.locator('#task-list li:visible');
      await frame.locator('#task-input').fill('   '); await click('#add-task');
      check(await rows().count() === 0, 'Whitespace input cannot create a task');
      for (const title of ['Ship release', 'ביקורת אבטחה']) { await frame.locator('#task-input').fill(title); await click('#add-task'); }
      check(await rows().count() === 2, 'Two distinct English/Hebrew tasks are added');
      check((await frame.locator('#task-input').inputValue()) === '', 'Task entry clears after successful add');
      await click('#task-list li:first-child .task-complete');
      check(await rows().first().locator('.task-complete').isChecked(), 'A trusted completion click completes exactly one task');
      check((await frame.locator('#remaining-count').innerText()).trim() === '1', 'Remaining count reflects the incomplete task');
      await reload(); frame = await getFrame(); await frame.locator('#filter').selectOption('all');
      check(await rows().first().locator('.task-complete').isChecked() && (await frame.locator('#remaining-count').innerText()).trim() === '1', 'Reload preserves actual completion and remaining count');
      await frame.locator('#filter').selectOption('completed');
      check(await rows().count() === 1 && await rows().first().locator('.task-title').innerText() === 'Ship release', 'Completed filter shows only completed work');
      await frame.locator('#filter').selectOption('active');
      check(await rows().count() === 1 && await rows().first().locator('.task-title').innerText() === 'ביקורת אבטחה', 'Active filter shows only active work');
      await frame.locator('#filter').selectOption('all'); await click('#task-list li:first-child .task-delete');
      check(await rows().count() === 1, 'Delete removes only the selected task');
      await reload(); frame = await getFrame(); await frame.locator('#filter').selectOption('all');
      check(await rows().count() === 1 && await rows().first().locator('.task-title').innerText() === 'ביקורת אבטחה', 'Reload preserves the surviving task and deletion');
      check(!(await rows().first().locator('.task-complete').isChecked()), 'Reload preserves the surviving task completion state');
      const literal = '<img src=x onerror=window.__productXss=1>';
      await frame.locator('#task-input').fill(literal); await click('#add-task');
      check(await rows().last().locator('.task-title').innerText() === literal && await frame.locator('#task-list img').count() === 0 && await frame.evaluate(() => window.__productXss === undefined), 'Task titles are rendered as safe literal text');
    },
  },
  stock: {
    title: 'Genuine inventory ledger — independent owner acceptance',
    goal: 'Design and build a polished accessible standalone inventory ledger in index.html, inline CSS/JS only and no network/dependencies. Start with no inventory items or demo data. Labelled #item-name and number #item-quantity plus button #save-item create a new item. Only trimmed nonempty names and nonnegative integer quantities are valid. #stock-list contains .stock-row rows with .stock-name literal text, .stock-quantity integer text, .receive-one button increases quantity by 1, .issue-one decreases by 1 but never below zero. Failed invalid input or issue from zero is explained visibly in #stock-error (role alert). #stock-search filters names case-insensitively; #stock-total contains only the integer total units of all items (put descriptive labels outside it). Persist rows and quantity changes in localStorage after reload. Safely render user text. Save using write_file then check_html with actual interactions/assertions, inspect and repair real failures. No implementation source is supplied.',
    focus: 'save-item',
    async accept({ getFrame, check, click, reload }) {
      let frame = await getFrame(); const rows = () => frame.locator('.stock-row:visible');
      async function add(name, quantity) { await frame.locator('#item-name').fill(name); await frame.locator('#item-quantity').fill(quantity); await click('#save-item'); }
      await add('Adapters', '3'); await add('Cables', '0');
      check(await rows().count() === 2 && (await frame.locator('#stock-total').innerText()).trim() === '3', 'Inventory creates positive and zero-quantity items with correct total');
      await click('.stock-row:first-child .receive-one');
      check((await rows().first().locator('.stock-quantity').innerText()).trim() === '4', 'Receiving adds exactly one unit');
      await click('.stock-row:first-child .issue-one');
      check((await rows().first().locator('.stock-quantity').innerText()).trim() === '3', 'Issuing removes exactly one unit');
      await click('.stock-row:first-child .issue-one');
      check((await rows().first().locator('.stock-quantity').innerText()).trim() === '2', 'A second issue continues updating stock rather than resetting');
      await click('.stock-row:nth-child(2) .issue-one');
      check((await rows().nth(1).locator('.stock-quantity').innerText()).trim() === '0' && (await frame.locator('#stock-error').innerText()).trim().length > 0, 'Zero stock cannot become negative and explains the error');
      await add('Invalid decimal', '1.5'); await add('Invalid negative', '-1');
      check(await rows().count() === 2, 'Fractional and negative starting quantities are rejected');
      await frame.locator('#stock-search').fill('aDaPt');
      check(await rows().count() === 1 && await rows().first().locator('.stock-name').innerText() === 'Adapters', 'Case-insensitive stock search filters matching names');
      await frame.locator('#stock-search').fill('');
      await reload(); frame = await getFrame(); await frame.locator('#stock-search').fill('');
      check(await rows().count() === 2 && (await rows().first().locator('.stock-quantity').innerText()).trim() === '2' && (await frame.locator('#stock-total').innerText()).trim() === '2', 'Reload preserves both items, operations and the correct total');
      const literal = '<img src=x onerror=window.__productXss=1>'; await add(literal, '2');
      check(await rows().last().locator('.stock-name').innerText() === literal && await frame.locator('#stock-list img').count() === 0 && await frame.evaluate(() => window.__productXss === undefined), 'Stock names are rendered as safe literal text');
    },
  },
  csv: {
    title: 'Genuine CSV report — independent owner acceptance',
    goal: 'Design and build a polished accessible standalone CSV report tool in index.html, inline CSS/JS only and no network/dependencies. Labelled textarea #csv-input accepts CSV with header name,amount. Button #analyze parses quoted CSV fields including commas and escaped double quotes. Accept only nonempty names and finite nonnegative decimal amounts, reject malformed/invalid rows with visible explanations identifying the original CSV line numbers (header is line 1) in #errors. #row-count contains only the integer accepted row count; #amount-total contains only the sum with exactly 2 decimals (put descriptive labels outside these numeric outputs). #report-table tbody contains one row per accepted item with name and amount cells. Treat all input as safe literal text, never executable HTML. Re-analysis replaces previous report rather than accumulating. Save with write_file then check_html using actual interactions and assertions, inspect failures and repair/recheck. No implementation source is supplied.',
    focus: 'analyze',
    async accept({ frame, check, click }) {
      const literal = '<img src=x onerror=window.__productXss=1>';
      await frame.locator('#csv-input').fill('name,amount\n"Doe, Jane",12.50\nWidget,7.25\nBad,nope\nNegative,-1\n"' + literal + '",2.25'); await click('#analyze');
      check((await frame.locator('#row-count').innerText()).trim() === '3', 'CSV report accepts exactly the three valid rows');
      check((await frame.locator('#amount-total').innerText()).trim() === '22.00', 'CSV sum excludes rejected values and has correct decimal precision');
      check(await frame.locator('#report-table tbody tr').count() === 3 && await frame.locator('#report-table tbody tr').first().locator('td').first().innerText() === 'Doe, Jane', 'Quoted comma CSV fields are parsed as one name');
      const invalidRowErrors=await frame.locator('#errors').innerText();
      check(/\b4\b/.test(invalidRowErrors) && /\b5\b/.test(invalidRowErrors), 'CSV error output includes distinct expected original line identifiers (4 and 5)');
      check(await frame.locator('#report-table img').count() === 0 && await frame.evaluate(() => window.__productXss === undefined) && (await frame.locator('#report-table').innerText()).includes(literal), 'CSV names render as safe literal text');
      await frame.locator('#csv-input').fill('name,amount\n"A ""quoted"" name",1.20'); await click('#analyze');
      check((await frame.locator('#row-count').innerText()).trim() === '1' && (await frame.locator('#amount-total').innerText()).trim() === '1.20' && await frame.locator('#report-table tbody tr td').first().innerText() === 'A "quoted" name', 'Re-analysis replaces results and parses escaped quotes');
      await frame.locator('#csv-input').fill('name,amount\n"Unclosed,5'); await click('#analyze');
      check((await frame.locator('#row-count').innerText()).trim() === '0' && (await frame.locator('#errors').innerText()).trim().length > 0, 'Unclosed quoted CSV input is rejected visibly rather than silently accepted');
      return {invalidRowErrors,malformedCsvError:await frame.locator('#errors').innerText()};
    },
  },
};
