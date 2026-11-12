// QA-only public-control review. The caller owns the authenticated Office frame,
// records native actions, and checks the real parent preview-state acknowledgement.
// This helper never writes Storage directly or changes generated product source.
const stable = data => JSON.stringify(Object.fromEntries(Object.entries(data).sort(([a], [b]) => a.localeCompare(b))));

export async function reviewTaskboard({ frame, fill, click, press, check, narrow, storage }) {
  const title = frame.locator('#task-title');
  const filter = frame.locator('#task-filter');
  const list = frame.locator('#task-list');
  const error = frame.locator('#task-error');
  const clear = frame.getByRole('button', { name: 'ניקוי משימות שהושלמו', exact: true });
  const canonical = [
    { title: 'בדיקת Enter', done: true },
    { title: '<b>בדיקה</b>', done: false },
    { title: 'A'.repeat(200), done: false },
  ];
  const snapshot = () => list.locator(':scope > li').evaluateAll(elements => elements.map(row => {
    const checkbox = row.querySelector('input[type="checkbox"]');
    const label = checkbox && Array.from(row.querySelectorAll('label')).find(item => item.htmlFor === checkbox.id);
    return {
      title: label?.textContent ?? checkbox?.getAttribute('aria-label') ?? '',
      done: checkbox?.checked ?? null,
      checkboxCount: row.querySelectorAll('input[type="checkbox"]').length,
      accessibleLabel: checkbox?.getAttribute('aria-label') ?? label?.textContent ?? '',
    };
  }));
  const records = async () => (await snapshot()).map(({ title: taskTitle, done }) => ({ title: taskTitle, done }));
  const equal = (actual, expected) => JSON.stringify(actual) === JSON.stringify(expected);
  async function expectRows(expected, label) {
    const actual = await snapshot();
    await check(equal(actual.map(({ title: taskTitle, done }) => ({ title: taskTitle, done })), expected), label, { actual, expected });
    await check(actual.every(row => row.checkboxCount === 1 && row.accessibleLabel === row.title), label + ': each real li has one native checkbox labelled by the exact title');
    for (const row of expected) {
      const checkbox = frame.getByRole('checkbox', { name: row.title, exact: true });
      await check(await checkbox.count() === 1 && await checkbox.isChecked() === row.done, label + ': accessible checkbox keeps exact title and completion for ' + row.title);
    }
  }
  async function add(value, enter = false) {
    await fill('task-title', value);
    if (enter) await press('task-title', 'Enter');
    else await click('task-add');
  }
  async function choose(value) {
    await filter.selectOption(value);
    await check(await filter.inputValue() === value, 'Native task filter selects ' + value);
  }
  async function complete(taskTitle, done) {
    const checkbox = frame.getByRole('checkbox', { name: taskTitle, exact: true });
    await checkbox.setChecked(done);
    // The product may re-render the checkbox or hide it under the active filter.
    // Its visible records are checked by the caller immediately afterwards.
  }

  for (const id of ['task-title', 'task-add', 'task-filter', 'task-list', 'task-error']) {
    await check(await frame.locator('#' + id).count() === 1, 'Taskboard public control #' + id + ' exists exactly once');
  }
  await check(await frame.locator('html').getAttribute('lang') === 'he' && await frame.locator('html').getAttribute('dir') === 'rtl', 'Taskboard declares Hebrew and right-to-left direction');
  await check(await list.evaluate(element => element.tagName === 'UL'), 'Taskboard task-list is a real unordered list');
  await check(await title.evaluate(element => element.form?.tagName === 'FORM') && await frame.locator('#task-add').evaluate(element => element.tagName === 'BUTTON' && element.type === 'submit'), 'Taskboard entry uses native form and submit-button semantics');
  await check(await frame.getByLabel('משימה חדשה', { exact: true }).count() === 1 && await frame.getByLabel('משימה חדשה', { exact: true }).getAttribute('id') === 'task-title', 'Task title has the exact persistent accessible label משימה חדשה');
  await check(await frame.locator('label[for="task-title"]').isVisible() && (await frame.locator('label[for="task-title"]').innerText()).trim() === 'משימה חדשה', 'Task title label remains visibly present beside the input');
  await check(await frame.getByLabel('סינון', { exact: true }).count() === 1 && await frame.getByLabel('סינון', { exact: true }).getAttribute('id') === 'task-filter', 'Task filter has the exact persistent accessible label סינון');
  await check(await frame.locator('label[for="task-filter"]').isVisible() && (await frame.locator('label[for="task-filter"]').innerText()).trim() === 'סינון', 'Task filter label remains visibly present');
  await check(await frame.getByRole('button', { name: 'הוספה', exact: true }).getAttribute('id') === 'task-add', 'Add is a native button with the required Hebrew name');
  await check(await clear.count() === 1 && await clear.getAttribute('id') === 'clear-completed', 'Clear completed is one native button with its exact Hebrew name');
  await check(equal(await filter.locator('option').evaluateAll(options => options.map(option => option.value)), ['all', 'open', 'done']), 'Task filter offers all, open, and done values');
  await check((await records()).length === 0 && await frame.getByRole('checkbox').count() === 0, 'Fresh taskboard begins with no task records or example checkboxes');
  await check((await frame.locator('main').innerText()).trim().length > 30 && await clear.isDisabled(), 'Empty taskboard supplies readable explanatory content and disables unavailable Clear');

  const emptyStorage = stable(await storage());
  await fill('task-title', '  typing a draft  ');
  await check(stable(await storage()) === emptyStorage && (await records()).length === 0, 'Typing a complete task draft writes no storage and adds no row');
  await fill('task-title', '   \t  ');
  await click('task-add');
  await check(await error.isVisible() && (await error.innerText()).trim().length > 0, 'Whitespace-only click submission displays useful visible validation');
  await check((await records()).length === 0 && stable(await storage()) === emptyStorage, 'Whitespace-only click submission adds no row and preserves exact saved data');
  await fill('task-title', '');
  await press('task-title', 'Enter');
  await check(await error.isVisible() && (await error.innerText()).trim().length > 0 && (await records()).length === 0 && stable(await storage()) === emptyStorage, 'Empty native Enter submission rejects visibly and atomically');

  await add('  בדיקת Enter  ', true);
  await expectRows([{ title: canonical[0].title, done: false }], 'Native Enter adds exactly one trimmed title');
  await check((await error.innerText()).trim() === '' && !(await title.getAttribute('aria-invalid')), 'Successful Add immediately clears stale validation and invalid state');
  await check(await title.inputValue() === '' && stable(await storage()) !== emptyStorage, 'Successful native Enter clears the draft and persists its new task');
  await add(canonical[1].title);
  await add(canonical[2].title);
  await expectRows(canonical.map(task => ({ ...task, done: false })), 'Button Add retains distinct literal and full 200-character titles');
  await check(await list.locator('b').count() === 0 && await list.locator('script').count() === 0 && (await list.innerText()).includes(canonical[1].title), 'Markup-bearing task title renders as literal text and creates no markup');
  const beforeDraft = stable(await storage());
  await fill('task-title', 'must remain a draft');
  await check(stable(await storage()) === beforeDraft && (await records()).length === 3, 'Typing after saved tasks does not mutate their storage or row count');
  await fill('task-title', '');

  await complete(canonical[0].title, true);
  await expectRows(canonical, 'Native checkbox marks exactly the selected task completed');
  await check(await clear.isEnabled(), 'Clear completed becomes available when a completed task exists');
  const completedRow = list.locator('li').filter({ has: frame.getByRole('checkbox', { name: canonical[0].title, exact: true }) });
  await check((await completedRow.innerText()).trim().length > canonical[0].title.length || await completedRow.locator('label').evaluate(element => getComputedStyle(element).textDecorationLine.includes('line-through')), 'Completed task has a visible completed-state treatment');
  await choose('open');
  await expectRows(canonical.slice(1), 'Open filter shows every unchecked task and excludes the completed task');
  await choose('done');
  await expectRows([canonical[0]], 'Done filter shows only the checked task');
  await choose('all');
  await expectRows(canonical, 'All filter restores every task and its completion state');
  await complete(canonical[0].title, false);
  await expectRows(canonical.map(task => ({ ...task, done: false })), 'Unchecking a task returns it to the open state without changing other tasks');
  await choose('done');
  await check((await records()).length === 0 && await clear.isDisabled(), 'Done filter with no completed records presents no false task rows');
  await check((await frame.locator('main').innerText()).trim().length > 30, 'Empty filtered state retains readable guidance');
  await choose('all');

  // Re-create one completed record before each filter-specific Clear. This makes
  // each assertion independent and exposes a Clear that only touches shown rows.
  for (const value of ['all', 'open', 'done']) {
    const disposable = 'למחיקה בסינון ' + value;
    await add(disposable);
    await complete(disposable, true);
    const beforeClear = stable(await storage());
    await choose(value);
    await check(await clear.isEnabled(), 'Clear remains available under ' + value + ' even when completed tasks are hidden');
    await click('clear-completed');
    await check(await filter.inputValue() === value && await clear.isDisabled(), 'Clear under ' + value + ' retains selected filter and removes all completed records');
    await check(stable(await storage()) !== beforeClear, 'Clear under ' + value + ' persists the changed record set');
    await expectRows(value === 'done' ? [] : canonical.map(task => ({ ...task, done: false })), 'Clear under ' + value + ' preserves every open record in the active filter');
    await choose('all');
    await expectRows(canonical.map(task => ({ ...task, done: false })), 'After Clear under ' + value + ', All confirms only the completed record was removed');
    await check(await frame.getByRole('checkbox', { name: disposable, exact: true }).count() === 0, 'Clear under ' + value + ' permanently removes that exact completed task from the list');
  }
  await complete(canonical[0].title, true);
  await expectRows(canonical, 'Canonical taskboard restored with one completed and two open tasks');
  await narrow('Taskboard full 200-character unbroken title at 375×650 stays readable without document overflow');
  await check(await title.inputValue() === '' && await filter.inputValue() === 'all', 'Canonical persistence state has an empty draft and All filter');
  return { kind: 'taskboard', filter: 'all', tasks: canonical };
}
