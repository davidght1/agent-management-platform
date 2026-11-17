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
      let frame=await getFrame();
      const rows=()=>frame.locator('#task-list li:visible');
      const task=title=>rows().filter({has:frame.getByText(title,{exact:true})});
      await frame.locator('#task-input').fill('   ');await click('#add-task');
      check(await rows().count()===0,'Whitespace input cannot create a task');
      for(const title of ['Ship release','ביקורת אבטחה']) {await frame.locator('#task-input').fill(title);await click('#add-task');}
      check(await rows().count()===2,'Two distinct English/Hebrew tasks are added');
      check(await frame.locator('#task-input').inputValue()==='','Task entry clears after successful add');
      const names=await rows().locator('.task-title').allTextContents();
      check(names.includes('Ship release')&&names.includes('ביקורת אבטחה'),'Both entered task titles are preserved independently of display order');
      const [first,second]=names;
      await click(task(first).locator('.task-complete'));
      check(await task(first).locator('.task-complete').isChecked(),'A trusted completion click updates the selected named task');
      check((await frame.locator('#remaining-count').innerText()).trim()==='1','Remaining count reflects the incomplete task');
      await reload();frame=await getFrame();await frame.locator('#filter').selectOption('all');
      check(await task(first).locator('.task-complete').isChecked()&&!(await task(second).locator('.task-complete').isChecked()),'Reload preserves the actual completed and incomplete tasks');
      await frame.locator('#filter').selectOption('completed');
      check(await rows().count()===1&&await task(first).count()===1,'Completed filter shows only completed work');
      await frame.locator('#filter').selectOption('active');
      check(await rows().count()===1&&await task(second).count()===1,'Active filter shows only active work');
      await click(task(second).locator('.task-complete'));
      check(await rows().count()===0&&(await frame.locator('#remaining-count').innerText()).trim()==='0','Completing a filtered task updates that task rather than another array item');
      await frame.locator('#filter').selectOption('all');
      check(await task(first).locator('.task-complete').isChecked()&&await task(second).locator('.task-complete').isChecked(),'Both named tasks retain their correct completion state');
      await reload();frame=await getFrame();await frame.locator('#filter').selectOption('all');
      check(await task(first).locator('.task-complete').isChecked()&&await task(second).locator('.task-complete').isChecked(),'Filtered completion survives reload');
      await click(task(first).locator('.task-complete'));
      await frame.locator('#filter').selectOption('completed');await click(task(second).locator('.task-delete'));
      await frame.locator('#filter').selectOption('all');
      check(await rows().count()===1&&await task(first).count()===1&&await task(second).count()===0,'Deleting a filtered task removes only the selected named task');
      await reload();frame=await getFrame();await frame.locator('#filter').selectOption('all');
      check(await rows().count()===1&&await task(first).count()===1&&!(await task(first).locator('.task-complete').isChecked()),'Reload preserves deletion and the surviving active task');
      const literal='<img src=x onerror=window.__productXss=1>';
      await frame.locator('#task-input').fill(literal);await click('#add-task');
      check(await frame.locator('#task-list img').count()===0&&await frame.evaluate(()=>window.__productXss===undefined),'Task title input cannot create executable markup');
      check(await task(literal).locator('.task-title').innerText()===literal,'Full markup-looking task title is preserved as literal text');
    },
  },
  stock: {
    title: 'Genuine inventory ledger — independent owner acceptance',
    goal: 'Design and build a polished accessible standalone inventory ledger in index.html, inline CSS/JS only and no network/dependencies. Start with no inventory items or demo data. Labelled #item-name and number #item-quantity plus button #save-item create a new item. Only trimmed nonempty names and nonnegative integer quantities are valid. #stock-list contains .stock-row rows with .stock-name literal text, .stock-quantity integer text, .receive-one button increases quantity by 1, .issue-one decreases by 1 but never below zero. Invalid input is explained visibly in #stock-error (role alert). At zero stock, issuing must either be disabled or be refused with a visible #stock-error explanation; quantity never becomes negative. #stock-search filters names case-insensitively; #stock-total contains only the integer total units of all items (put descriptive labels outside it). Persist rows and quantity changes in localStorage after reload. Safely render user text. Save using write_file then check_html with actual interactions/assertions, inspect and repair real failures. No implementation source is supplied.',
    focus: 'save-item',
    async accept({getFrame,check,click,reload}) {
      let frame=await getFrame();const rows=()=>frame.locator('.stock-row:visible');
      const item=name=>rows().filter({has:frame.getByText(name,{exact:true})});
      async function add(name,quantity){await frame.locator('#item-name').fill(name);await frame.locator('#item-quantity').fill(quantity);await click('#save-item');}
      await add('   ','2');check(await rows().count()===0,'Whitespace item names are rejected');
      await add('Missing quantity','');check(await rows().count()===0,'An empty quantity cannot silently become zero');
      await add('Adapters','3');await add('Cables','0');
      check(await rows().count()===2&&(await frame.locator('#stock-total').innerText()).trim()==='3','Positive and zero-quantity inventory items have the correct total');
      await click(item('Adapters').locator('.receive-one'));check((await item('Adapters').locator('.stock-quantity').innerText()).trim()==='4','Receiving adds exactly one unit to the named item');
      await click(item('Adapters').locator('.issue-one'));check((await item('Adapters').locator('.stock-quantity').innerText()).trim()==='3','Issuing removes exactly one unit from the named item');
      await click(item('Adapters').locator('.issue-one'));check((await item('Adapters').locator('.stock-quantity').innerText()).trim()==='2','A second issue continues updating the named stock item');
      const zeroIssue=item('Cables').locator('.issue-one'),zeroDisabled=!(await zeroIssue.isEnabled());if(!zeroDisabled)await click(zeroIssue);
      check((await item('Cables').locator('.stock-quantity').innerText()).trim()==='0'&&(zeroDisabled||(await frame.locator('#stock-error').innerText()).trim().length>0),'Zero stock is protected by a disabled issue action or a visible refusal explanation');
      await add('Invalid decimal','1.5');await add('Invalid negative','-1');check(await rows().count()===2,'Fractional and negative starting quantities are rejected');
      await frame.locator('#stock-search').fill('aDaPt');check(await rows().count()===1&&await item('Adapters').count()===1,'Case-insensitive search filters the named item');
      await frame.locator('#stock-search').fill('');await reload();frame=await getFrame();await frame.locator('#stock-search').fill('');
      check(await rows().count()===2&&(await item('Adapters').locator('.stock-quantity').innerText()).trim()==='2'&&(await frame.locator('#stock-total').innerText()).trim()==='2','Reload preserves changed quantities and the correct total');
      const literal='<img src=x onerror=window.__productXss=1>';await add(literal,'2');
      check(await frame.locator('#stock-list img').count()===0&&await frame.evaluate(()=>window.__productXss===undefined),'Stock name input cannot create executable markup');
      check(await item(literal).locator('.stock-name').innerText()===literal,'Full markup-looking stock name is preserved as literal text');
    },
  },
  csv: {
    title: 'Genuine CSV report — independent owner acceptance',
    goal: 'Design and build a polished accessible standalone CSV report tool in index.html, inline CSS/JS only and no network/dependencies. Labelled textarea #csv-input accepts CSV with header name,amount. Button #analyze parses quoted CSV fields including commas and escaped double quotes. Accept Unicode names. Accept only trimmed nonempty names and nonempty finite nonnegative decimal amounts, reject malformed/invalid rows with visible explanations identifying the original CSV line numbers (header is line 1) in #errors. #row-count contains only the integer accepted row count; #amount-total contains only the sum with exactly 2 decimals (put descriptive labels outside these numeric outputs). #report-table tbody contains one row per accepted item with name and amount cells. Treat all input as safe literal text, never executable HTML. Re-analysis replaces previous report rather than accumulating. Save with write_file then check_html using actual interactions and assertions, inspect failures and repair/recheck. No implementation source is supplied.',
    focus: 'analyze',
    async accept({ frame, check, click }) {
      const literal = '<img src=x onerror=window.__productXss=1>';
      await frame.locator('#csv-input').fill('name,amount\n"Doe, Jane",12.50\nWidget,7.25\nBad,nope\nNegative,-1\n"' + literal + '",2.25'); await click('#analyze');
      check((await frame.locator('#row-count').innerText()).trim() === '3', 'CSV report accepts exactly the three valid rows');
      check((await frame.locator('#amount-total').innerText()).trim() === '22.00', 'CSV sum excludes rejected values and has correct decimal precision');
      check(await frame.locator('#report-table tbody tr').count() === 3 && await frame.locator('#report-table tbody tr').filter({has:frame.getByText('Doe, Jane',{exact:true})}).count() === 1, 'Quoted comma CSV fields are parsed as one name');
      const invalidRowErrors=await frame.locator('#errors').innerText();
      check(/\b4\b/.test(invalidRowErrors) && /\b5\b/.test(invalidRowErrors), 'CSV error output includes distinct expected original line identifiers (4 and 5)');
      check(await frame.locator('#report-table img').count() === 0 && await frame.evaluate(() => window.__productXss === undefined) && (await frame.locator('#report-table').innerText()).includes(literal), 'CSV names render as safe literal text');
      await frame.locator('#csv-input').fill('name,amount\n"A ""quoted"" name",1.20'); await click('#analyze');
      check((await frame.locator('#row-count').innerText()).trim() === '1' && (await frame.locator('#amount-total').innerText()).trim() === '1.20' && await frame.locator('#report-table tbody tr td').first().innerText() === 'A "quoted" name', 'Re-analysis replaces results and parses escaped quotes');
      await frame.locator('#csv-input').fill('name,amount\n,3\n"   ",4\nEmpty,\nSpaces,   \nInfinite,Infinity\nשלום,1.25');await click('#analyze');
      const edgeCaseErrors=await frame.locator('#errors').innerText();
      check((await frame.locator('#row-count').innerText()).trim()==='1'&&(await frame.locator('#amount-total').innerText()).trim()==='1.25'&&await frame.locator('#report-table tbody tr td').first().innerText()==='שלום','Empty/whitespace fields and Infinity are rejected while a valid Hebrew name is preserved');
      await frame.locator('#csv-input').fill('name,amount\n"Unclosed,5'); await click('#analyze');
      check((await frame.locator('#row-count').innerText()).trim() === '0' && (await frame.locator('#errors').innerText()).trim().length > 0, 'Unclosed quoted CSV input is rejected visibly rather than silently accepted');
      return {invalidRowErrors,edgeCaseErrors,malformedCsvError:await frame.locator('#errors').innerText()};
    },
  },
};
