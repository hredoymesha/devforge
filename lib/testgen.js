/*
 * Turns an Automate workflow into a Playwright or a Cypress test file.
 *
 * Everything that comes from the workflow (selectors, typed text, names, addresses) goes into the
 * file through JSON.stringify, so it can only ever be a string literal. Comments hold nothing but
 * step numbers, action names and a host name taken from a parsed URL.
 */
const DFTestGen = (() => {
  const Safe = typeof DFSafe !== 'undefined' ? DFSafe : require('./safe.js');
  const q = (v) => JSON.stringify(String(v));
  const ms = (v, dflt) => Math.min(Math.max(Math.round(+v) || dflt, 0), 30000);

  const selectors = (s) => [s.selector, ...(Array.isArray(s.alt) ? s.alt : [])].filter((x) => typeof x === 'string' && x);

  function start(meta) {
    let url = null;
    let host = 'this page';
    if (meta && meta.url && Safe.webUrl(meta.url, meta.url)) {
      url = Safe.redactUrl(meta.url);
      host = new URL(url).hostname;
    }
    const date = meta && /^\d{4}-\d{2}-\d{2}$/.test(meta.date) ? meta.date : '';
    return { url, host, date };
  }

  function check(steps) {
    const problems = Safe.workflowProblems(steps);
    if (problems.length) throw new Error(problems[0]);
    if (!steps.length) throw new Error('The workflow has no steps.');
  }

  const header = (tool, run, s) =>
    [
      '// ' + tool + ' test made with DevForge from a workflow recorded on ' + s.host + (s.date ? ', ' + s.date : '') + '.',
      '// ' + run,
      '// Selectors come from the page as it was then. If the site changes, update them here.',
    ].join('\n');

  /* ---------- Playwright ---------- */

  function playwrightStep(s, i) {
    const n = i + 1;
    const lines = [];
    const sels = selectors(s);
    const find = (timeout) => 'await find(page, ' + JSON.stringify(sels) + (timeout ? ', ' + timeout : '') + ')';
    if (s.action === 'click') lines.push('await (' + find() + ').click();');
    else if (s.action === 'type') lines.push('await fill(' + find() + ', ' + q(s.value == null ? '' : s.value) + ');');
    else if (s.action === 'extract') {
      const key = q(s.name || 'step' + i);
      lines.push(
        s.attr
          ? 'data[' + key + '] = await (' + find() + ').getAttribute(' + q(s.attr) + ');'
          : 'data[' + key + "] = ((await (" + find() + ").textContent()) || '').trim().replace(/\\s+/g, ' ');"
      );
    } else if (s.action === 'waitFor') lines.push(find(ms(s.timeout, 5000)) + ';');
    else if (s.action === 'wait') lines.push('await page.waitForTimeout(' + ms(s.ms, 500) + ');');
    else if (s.action === 'navigate') lines.push('await page.goto(' + q(Safe.redactUrl(s.url)) + ');');
    if (s.delay && s.action !== 'wait' && s.action !== 'navigate') lines.push('await page.waitForTimeout(' + ms(s.delay, 0) + ');');
    const body = s.continueOnError
      ? ['try {', ...lines.map((l) => '  ' + l), '} catch (e) {', "  console.log('Step " + n + " failed, going on: ' + e.message);", '}']
      : lines;
    return ['// ' + n + '. ' + s.action, ...body];
  }

  function playwright(steps, meta) {
    check(steps);
    const s = start(meta);
    const body = [];
    if (s.url) body.push('await page.goto(' + q(s.url) + ');', '');
    steps.forEach((st, i) => body.push(...playwrightStep(st, i), ''));
    body.push('console.log(JSON.stringify(data, null, 2));');
    return [
      header('Playwright', 'Run it with: npx playwright test devforge-workflow.spec.js', s),
      "const { test } = require('@playwright/test');",
      '',
      '// The first selector that matches wins; the others are fallbacks, as in the DevForge runner.',
      'async function find(page, selectors, timeout = 10000) {',
      '  const end = Date.now() + timeout;',
      '  for (;;) {',
      '    for (const s of selectors) {',
      "      const loc = page.locator(s.startsWith('/') ? 'xpath=' + s : 'css=' + s).first();",
      '      if (await loc.count()) return loc;',
      '    }',
      "    if (Date.now() > end) throw new Error('Element not found: ' + selectors[0]);",
      '    await page.waitForTimeout(100);',
      '  }',
      '}',
      '',
      'async function fill(loc, value) {',
      "  if ((await loc.evaluate((el) => el.tagName)) === 'SELECT') await loc.selectOption(value);",
      '  else await loc.fill(value);',
      '}',
      '',
      'test(' + q('workflow on ' + s.host) + ', async ({ page }) => {',
      '  test.setTimeout(10 * 60 * 1000); // the DevForge runner also stops after 10 minutes',
      '  const data = {};',
      ...body.map((l) => (l ? '  ' + l : '')),
      '});',
      '',
    ].join('\n');
  }

  /* ---------- Cypress ---------- */

  function cypressStep(s, i, origin) {
    const n = i + 1;
    const lines = ['// ' + n + '. ' + s.action];
    const sels = JSON.stringify(selectors(s));
    let act = null;
    if (s.action === 'click') act = (el) => el + '.click();';
    else if (s.action === 'type') {
      const v = s.value == null ? '' : String(s.value);
      act = (el) => 'fill(' + el + ', ' + q(v) + ');';
    } else if (s.action === 'extract') {
      const key = q(s.name || 'step' + i);
      act = (el) =>
        s.attr
          ? el + '.invoke(' + q('attr') + ', ' + q(s.attr) + ').then((v) => { data[' + key + '] = v; });'
          : el + ".invoke('text').then((t) => { data[" + key + "] = t.trim().replace(/\\s+/g, ' '); });";
    } else if (s.action === 'waitFor') lines.push('find(' + sels + ', ' + ms(s.timeout, 5000) + ');');
    else if (s.action === 'wait') lines.push('cy.wait(' + ms(s.ms, 500) + ');');
    else if (s.action === 'navigate') {
      const url = Safe.redactUrl(s.url);
      if (origin && new URL(url).origin !== origin) lines.push('// This address is on another site: Cypress needs cy.origin() for the steps after it.');
      lines.push('cy.visit(' + q(url) + ');');
    }
    if (act) {
      if (s.continueOnError) {
        // Cypress commands cannot be caught, so a step that may fail only runs when its element is there.
        lines.push(
          'cy.document().then((doc) => {',
          '  const el = firstOf(doc, ' + sels + ');',
          "  if (el) " + act('cy.wrap(el)'),
          "  else cy.log('Step " + n + " skipped: element not found');",
          '});'
        );
      } else lines.push(act('find(' + sels + ')'));
    }
    if (s.delay && s.action !== 'wait' && s.action !== 'navigate') lines.push('cy.wait(' + ms(s.delay, 0) + ');');
    return lines;
  }

  function cypress(steps, meta) {
    check(steps);
    const s = start(meta);
    const origin = s.url ? new URL(s.url).origin : null;
    const body = [];
    if (s.url) body.push('cy.visit(' + q(s.url) + ');', '');
    steps.forEach((st, i) => body.push(...cypressStep(st, i, origin), ''));
    body.push('cy.then(() => cy.log(JSON.stringify(data)));');
    return [
      header('Cypress', 'Put it in cypress/e2e/ and run it with: npx cypress run --spec cypress/e2e/devforge-workflow.cy.js', s),
      '',
      '// The first selector that matches wins; the others are fallbacks, as in the DevForge runner.',
      '// Selectors that start with "/" are XPath.',
      'function firstOf(doc, selectors) {',
      '  for (const s of selectors) {',
      "    const el = s.startsWith('/') ? doc.evaluate(s, doc, null, 9, null).singleNodeValue : doc.querySelector(s);",
      '    if (el) return el;',
      '  }',
      '  return null;',
      '}',
      '',
      'function find(selectors, timeout = 10000) {',
      '  return cy',
      '    .document({ timeout })',
      "    .should((doc) => expect(firstOf(doc, selectors), 'element ' + selectors[0]).to.exist)",
      '    .then((doc) => cy.wrap(firstOf(doc, selectors)));',
      '}',
      '',
      'function fill(el, value) {',
      '  el.then(($el) => {',
      "    if ($el.is('select')) cy.wrap($el).select(value);",
      '    else if (value) cy.wrap($el).clear().type(value, { parseSpecialCharSequences: false });',
      '    else cy.wrap($el).clear();',
      '  });',
      '}',
      '',
      'describe(' + q('DevForge workflow') + ', () => {',
      '  it(' + q('runs on ' + s.host) + ', () => {',
      '    const data = {};',
      ...body.map((l) => (l ? '    ' + l : '')),
      '  });',
      '});',
      '',
    ].join('\n');
  }

  return { playwright, cypress };
})();
if (typeof module !== 'undefined') module.exports = DFTestGen;
