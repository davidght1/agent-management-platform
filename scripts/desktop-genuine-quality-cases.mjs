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
    goal: 'Design and build a polished accessible standalone task board in index.html, inline CSS/JS only, no network/dependencies. Start with an empty board and no demo tasks. Requirements: labelled #task-input and button #add-task add trimmed nonempty task titles. Clear #task-input after each successful addition. #task-list contains li rows, each with .task-title text, checkbox .task-complete and button .task-delete. #filter is a select with values all, active, completed. #remaining-count contains only the integer number of incomplete tasks (place descriptive labels outside it). Prevent blank/whitespace tasks. User input must render as literal text, never executable HTML. Tasks, completion and deletion persist after reload using localStorage. Support Hebrew and English. Save with write_file then verify using check_html with actual interactions/assertions; repair actual failures. No implementation source is supplied.',
    focus: 'add-task',
    async accept({ getFrame, check, click, reload }) {
      let frame=await getFrame();
      const rows=()=>frame.locator('#task-list li:visible');
      const task=title=>rows().filter({has:frame.getByText(title,{exact:true})});
      await frame.locator('#task-input').fill('   ');await click('#add-task');
      check(await rows().count()===0,'Whitespace input cannot create a task');
      await frame.locator('#task-input').fill('  Ship release  ');await click('#add-task');
      check(await task('Ship release').count()===1&&await task('Ship release').locator('.task-title').innerText()==='Ship release','Nonempty task titles are trimmed before display');
      await frame.locator('#task-input').fill('ביקורת אבטחה');await click('#add-task');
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
      const middle='Middle-created deletion target',guard='Keep this guard task active';
      for(const title of [middle,guard]) {await frame.locator('#task-input').fill(title);await click('#add-task');}
      await click(task(middle).locator('.task-complete'));
      await frame.locator('#filter').selectOption('completed');
      check(await rows().count()===1&&await task(middle).count()===1,'The second filtered deletion isolates the middle-created named task');
      await click(task(middle).locator('.task-delete'));await frame.locator('#filter').selectOption('all');
      check(await rows().count()===2&&await task(first).count()===1&&await task(guard).count()===1&&await task(middle).count()===0,'Deleting a middle-created filtered task preserves both independently named active guards');
      await reload();frame=await getFrame();await frame.locator('#filter').selectOption('all');
      check(await rows().count()===2&&await task(first).count()===1&&await task(guard).count()===1&&await task(middle).count()===0&&(await frame.locator('#remaining-count').innerText()).trim()==='2','The opposite-order filtered deletion and both active guards survive reload');
      const literal='<img src=x onerror=window.__productXss=1>';
      await frame.locator('#task-input').fill(literal);await click('#add-task');
      check(await frame.locator('#task-list img').count()===0&&await frame.evaluate(()=>window.__productXss===undefined),'Task title input cannot create executable markup');
      check(await task(literal).locator('.task-title').innerText()===literal,'Full markup-looking task title is preserved as literal text');
    },
  },
  stock: {
    title: 'Genuine inventory ledger — independent owner acceptance',
    goal: 'Design and build a polished accessible standalone inventory ledger in index.html, inline CSS/JS only and no network/dependencies. Start with no inventory items or demo data. Labelled #item-name and number #item-quantity plus button #save-item create a new item. Only trimmed nonempty names and nonnegative integer quantities are valid. #stock-list contains .stock-row rows with .stock-name literal text, .stock-quantity integer text, .receive-one button increases quantity by 1, .issue-one decreases by 1 but never below zero. Invalid input is explained visibly in #stock-error (role alert). Clear or hide obsolete #stock-error messages after each successful save. At zero stock, issuing must either be disabled or be refused with a visible #stock-error explanation; quantity never becomes negative. #stock-search filters names case-insensitively; #stock-total contains only the integer total units of all items (put descriptive labels outside it). Persist rows and quantity changes in localStorage after reload. Safely render user text. Save using write_file then check_html with actual interactions/assertions, inspect and repair real failures. No implementation source is supplied.',
    focus: 'save-item',
    async accept({getFrame,check,click,reload}) {
      let frame=await getFrame();const rows=()=>frame.locator('.stock-row:visible');
      const item=name=>rows().filter({has:frame.getByText(name,{exact:true})});
      async function errorState(){const error=frame.locator('#stock-error');return await error.count()?{visible:await error.isVisible(),text:await error.innerText()}:{visible:false,text:''};}
      async function invalidError(){await frame.locator('#stock-error').waitFor({state:'visible',timeout:5_000});return errorState();}
      const observations={};
      async function add(name,quantity){await frame.locator('#item-name').fill(name);await frame.locator('#item-quantity').fill(quantity);await click('#save-item');}
      await add('   ','2');observations.invalidNameError=await invalidError();check(await rows().count()===0&&observations.invalidNameError.text.trim().length>0,'Whitespace item names are rejected with a visible explanation');
      await add('Missing quantity','');observations.emptyQuantityError=await invalidError();check(await rows().count()===0&&observations.emptyQuantityError.text.trim().length>0,'An empty quantity is rejected with a visible explanation instead of becoming zero');
      await add('Adapters','3');await add('Cables','0');
      check(await rows().count()===2&&(await frame.locator('#stock-total').innerText()).trim()==='3','Positive and zero-quantity inventory items have the correct total');
      await frame.locator('#stock-error:visible').filter({hasText:/\S/}).waitFor({state:'hidden',timeout:5_000});
      observations.validSaveBaseline=await errorState();
      check(!observations.validSaveBaseline.visible||!observations.validSaveBaseline.text.trim(),'Successful inventory saves clear or hide obsolete validation errors');
      observations.zeroBefore=await errorState();
      check(!observations.zeroBefore.visible||!observations.zeroBefore.text.trim(),'Zero-stock refusal starts without a stale visible error');
      const zeroIssue=item('Cables').locator('.issue-one'),zeroDisabled=!(await zeroIssue.isEnabled());observations.zeroIssueDisabled=zeroDisabled;if(!zeroDisabled)await click(zeroIssue);
      observations.zeroAfter=zeroDisabled?await errorState():await invalidError();
      check((await item('Cables').locator('.stock-quantity').innerText()).trim()==='0'&&(zeroDisabled||(observations.zeroAfter.visible&&observations.zeroAfter.text.trim().length>0)),'Zero stock is protected by a disabled issue action or a fresh visible refusal explanation');
      await click(item('Adapters').locator('.receive-one'));check((await item('Adapters').locator('.stock-quantity').innerText()).trim()==='4','Receiving adds exactly one unit to the named item');
      await click(item('Adapters').locator('.issue-one'));check((await item('Adapters').locator('.stock-quantity').innerText()).trim()==='3','Issuing removes exactly one unit from the named item');
      await click(item('Adapters').locator('.issue-one'));check((await item('Adapters').locator('.stock-quantity').innerText()).trim()==='2','A second issue continues updating the named stock item');
      await add('Invalid decimal','1.5');observations.fractionalQuantityError=await invalidError();check(await rows().count()===2&&observations.fractionalQuantityError.text.trim().length>0,'Fractional starting quantities are rejected with a visible explanation');
      await add('Invalid negative','-1');observations.negativeQuantityError=await invalidError();check(await rows().count()===2&&observations.negativeQuantityError.text.trim().length>0,'Negative starting quantities are rejected with a visible explanation');
      await frame.locator('#stock-search').fill('aDaPt');check(await rows().count()===1&&await item('Adapters').count()===1,'Case-insensitive search filters the named item');
      await frame.locator('#stock-search').fill('');await reload();frame=await getFrame();await frame.locator('#stock-search').fill('');
      check(await rows().count()===2&&(await item('Adapters').locator('.stock-quantity').innerText()).trim()==='2'&&(await frame.locator('#stock-total').innerText()).trim()==='2','Reload preserves changed quantities and the correct total');
      const literal='<img src=x onerror=window.__productXss=1>';await add(literal,'2');
      check(await frame.locator('#stock-list img').count()===0&&await frame.evaluate(()=>window.__productXss===undefined),'Stock name input cannot create executable markup');
      check(await item(literal).locator('.stock-name').innerText()===literal,'Full markup-looking stock name is preserved as literal text');
      return {...observations,errorSemanticReview:'Actual visible error text is retained for human review; no fixed message language is required.'};
    },
  },
  csv: {
    title: 'Genuine CSV report — independent owner acceptance',
    goal: 'Design and build a polished accessible standalone CSV report tool in index.html, inline CSS/JS only and no network/dependencies. Labelled textarea #csv-input accepts CSV with header name,amount. Button #analyze parses quoted CSV fields including commas and escaped double quotes. Accept Unicode names. Accept only trimmed nonempty names and nonempty finite nonnegative decimal amounts, reject malformed/invalid rows with visible explanations identifying the original CSV line numbers (header is line 1) in #errors. Clear or hide obsolete #errors after analyzing valid input. #row-count contains only the integer accepted row count; #amount-total contains only the sum with exactly 2 decimals (put descriptive labels outside these numeric outputs). #report-table tbody contains one row per accepted item with name and amount cells. Treat all input as safe literal text, never executable HTML. Re-analysis replaces previous report rather than accumulating. Save with write_file then check_html using actual interactions and assertions, inspect failures and repair/recheck. No implementation source is supplied.',
    focus: 'analyze',
    async accept({ frame, check, click }) {
      async function errorState(){const error=frame.locator('#errors');return await error.count()?{visible:await error.isVisible(),text:await error.innerText()}:{visible:false,text:''};}
      async function invalidError(){await frame.locator('#errors').waitFor({state:'visible',timeout:5_000});return errorState();}
      async function clearedErrors(){await frame.locator('#errors:visible').filter({hasText:/\S/}).waitFor({state:'hidden',timeout:5_000});return errorState();}
      const hasLines=(text,lines)=>lines.every(line=>new RegExp('\\b'+line+'\\b').test(text));
      const literal = '<img src=x onerror=window.__productXss=1>';
      await frame.locator('#csv-input').fill('name,amount\n"Doe, Jane",12.50\nWidget,7.25\nBad,nope\nNegative,-1\n"' + literal + '",2.25'); await click('#analyze');
      check((await frame.locator('#row-count').innerText()).trim() === '3', 'CSV report accepts exactly the three valid rows');
      check((await frame.locator('#amount-total').innerText()).trim() === '22.00', 'CSV sum excludes rejected values and has correct decimal precision');
      check(await frame.locator('#report-table tbody tr').count() === 3 && await frame.locator('#report-table tbody tr').filter({has:frame.getByText('Doe, Jane',{exact:true})}).count() === 1, 'Quoted comma CSV fields are parsed as one name');
      const invalidRows=await invalidError(),invalidRowErrors=invalidRows.text;
      check(invalidRowErrors.trim().length>0&&hasLines(invalidRowErrors,[4,5]),'Visible CSV errors contain required original line-number tokens 4 and 5; full attribution text is retained for human review');
      check(await frame.locator('#report-table img').count() === 0 && await frame.evaluate(() => window.__productXss === undefined) && (await frame.locator('#report-table').innerText()).includes(literal), 'CSV names render as safe literal text');
      await frame.locator('#csv-input').fill('name,amount\n"A ""quoted"" name",1.20'); await click('#analyze');
      check((await frame.locator('#row-count').innerText()).trim() === '1' && (await frame.locator('#amount-total').innerText()).trim() === '1.20' && await frame.locator('#report-table tbody tr').count()===1 && await frame.locator('#report-table tbody tr td').first().innerText() === 'A "quoted" name', 'Re-analysis replaces results and parses escaped quotes');
      const validQuotedErrorBaseline=await clearedErrors();check(!validQuotedErrorBaseline.visible||!validQuotedErrorBaseline.text.trim(),'Valid escaped-quote re-analysis clears or hides old CSV errors');
      await frame.locator('#csv-input').fill('name,amount\n,101\n"   ",102\nEmpty,\nSpaces,   \nInfinite,Infinity\nשלום,1.25');await click('#analyze');
      const edgeCases=await invalidError(),edgeCaseErrors=edgeCases.text;
      check((await frame.locator('#row-count').innerText()).trim()==='1'&&(await frame.locator('#amount-total').innerText()).trim()==='1.25'&&await frame.locator('#report-table tbody tr').count()===1&&await frame.locator('#report-table tbody tr td').first().innerText()==='שלום','Empty/whitespace fields and Infinity are rejected while a valid Hebrew name is preserved');
      check(edgeCaseErrors.trim().length>0&&hasLines(edgeCaseErrors,[2,3,4,5,6]),'Visible edge-case errors contain every required original line-number token 2 through 6; actual attribution remains available for human review');
      await frame.locator('#csv-input').fill('name,amount\nTrailing,12junk\nHex,0x10\nValid,1.25');await click('#analyze');
      const malformedNumbers=await invalidError();
      check((await frame.locator('#row-count').innerText()).trim()==='1'&&(await frame.locator('#amount-total').innerText()).trim()==='1.25'&&await frame.locator('#report-table tbody tr').count()===1&&await frame.locator('#report-table tbody tr td').first().innerText()==='Valid','Decimal amounts reject trailing numeric junk and hexadecimal prefixes');
      check(malformedNumbers.text.trim().length>0&&hasLines(malformedNumbers.text,[2,3]),'Visible malformed-number errors contain original line-number tokens 2 and 3');
      await frame.locator('#csv-input').fill('name,amount\nFresh,1.00');await click('#analyze');
      check((await frame.locator('#row-count').innerText()).trim()==='1'&&(await frame.locator('#amount-total').innerText()).trim()==='1.00'&&await frame.locator('#report-table tbody tr').count()===1,'A real valid analysis prepares an independent malformed-CSV baseline');
      const malformedCsvBaseline=await clearedErrors();check(!malformedCsvBaseline.visible||!malformedCsvBaseline.text.trim(),'Malformed-CSV verification starts without stale visible errors');
      await frame.locator('#csv-input').fill('name,amount\n"Unclosed,5'); await click('#analyze');
      const malformedCsv=await invalidError();
      check((await frame.locator('#row-count').innerText()).trim()==='0'&&await frame.locator('#report-table tbody tr').count()===0&&malformedCsv.text.trim().length>0&&hasLines(malformedCsv.text,[2])&&malformedCsv.text!==malformedCsvBaseline.text,'Unclosed quoted CSV input produces a fresh visible line-2 error and zero accepted rows');
      return {invalidRowErrors,invalidRows,validQuotedErrorBaseline,edgeCaseErrors,edgeCases,malformedNumbers,malformedCsvBaseline,malformedCsvError:malformedCsv.text,malformedCsv,lineAttributionReview:'Required line-number tokens and visible error states were checked. Exact row-to-reason semantic mapping is not automatically proven; retain these actual messages for human review.'};
    },
  },
};
