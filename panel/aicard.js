/*
 * The answer card. It shows DevForge's own measured facts at once, then asks an on-device engine when
 * one is turned on for this kind of question, and shows the answer only as far as the gate verified it.
 * With no engine, "Send to chat" gives the same grounded prompt to a chat site, and a reply pasted back
 * goes through the same gate. Everything is text: links and Markdown in an answer are never rendered.
 */
const DFAICard = (() => {
  // On-device engines the card can ask, by router id. DevForge Engine packs join in M5.
  const ENGINES = { chrome: { ask: (task, opts) => DFAIEngine.ask(task, opts) } };
  const FEEDBACK_KEY = 'aiFeedback';

  const strictness = () => (DFAIReport.STRICTNESS.includes(DF.state.settings.aiStrictness) ? DF.state.settings.aiStrictness : 'balanced');
  const gateEnv = () => ({ tabNames: DFGuide.CARDS.map((c) => c.name), cssSupports: (p, v) => CSS.supports(p, v) });

  async function engineEnv() {
    const setting = DF.state.settings.aiEngine || 'auto';
    if (setting === 'off') return { setting };
    const st = await DFAIEngine.state();
    return { setting, chrome: st.state, message: st.message };
  }

  const mark = (status) => {
    const m = DFAIReport.MARKS[status];
    return h('span', { class: 'ai-mark ai-' + status }, m.icon + ' ' + m.label);
  };

  // One claim with its mark, and its evidence ids as buttons that show the evidence text.
  function claimItem(c, task, opts = {}) {
    const ev = h('div', { class: 'ai-ev', hidden: true });
    const ids = (c.evidence || []).filter((id) => task.evidence.some((e) => e.id === id));
    return h(
      'li',
      { class: opts.struck ? 'ai-struck' : null },
      mark(c.status),
      ' ',
      h('span', { class: c.status === 'unchecked' ? 'ai-text ai-unchecked' : 'ai-text' }, c.text),
      ids.map((id) =>
        h(
          'button',
          {
            class: 'ai-cite',
            'aria-expanded': 'false',
            'aria-label': 'Evidence ' + id,
            on: {
              click: (e) => {
                const open = e.currentTarget.getAttribute('aria-expanded') !== 'true';
                e.currentTarget.setAttribute('aria-expanded', String(open));
                ev.hidden = !open;
                clear(ev).append(open ? task.evidence.find((x) => x.id === id).text : '');
              },
            },
          },
          id
        )
      ),
      c.why && c.why.length && opts.struck ? h('div', { class: 'sev-info' }, c.why.join('; ')) : '',
      ev
    );
  }

  function factsBox(task) {
    const f = DFAIGate.factsCard(task);
    return h(
      'div',
      { class: 'ai-facts' },
      h('div', { class: 'ai-sub' }, 'What DevForge measured'),
      h('p', { class: 'ai-headline' }, f.headline),
      f.claims.length ? h('ul', { class: 'ai-list' }, f.claims.map((c) => h('li', null, c.text))) : ''
    );
  }

  // A gated answer as the card shows it under the current Strictness.
  function answerBox(answer, result, task) {
    const show = DFAIReport.shown(result.verdict, strictness());
    const byText = (c, i) => ({ ...c, evidence: (answer.claims[i] || {}).evidence || [] });
    if (show === 'answer')
      return h(
        'div',
        { class: 'ai-answer' },
        h('p', { class: 'ai-headline' }, answer.headline),
        result.claims.length ? h('ul', { class: 'ai-list' }, result.claims.map((c, i) => claimItem(byText(c, i), task))) : '',
        answer.fix ? h('div', { class: 'mono ai-fix' }, `${answer.fix.selector}: ${answer.fix.attribute}="${answer.fix.value}"`) : ''
      );
    if (show === 'abstain') return h('div', { class: 'ai-answer sev-info' }, 'The model said the evidence is not enough to answer. The facts above are what DevForge measured.');
    if (show === 'draft')
      return h(
        'details',
        { class: 'ai-draft' },
        h('summary', null, 'Blocked draft (Developer mode, never apply it)'),
        h('p', { class: 'ai-headline ai-struck' }, answer && typeof answer.headline === 'string' ? answer.headline : '(no headline)'),
        h('ul', { class: 'ai-list' }, result.claims.map((c, i) => claimItem(byText(c, i), task, { struck: c.status === 'contradicted' })))
      );
    return h(
      'div',
      { class: 'ai-answer sev-info' },
      result.verdict === 'notes'
        ? 'Not shown: Strict shows only fully verified answers, and this one has advice that cannot be machine-checked.'
        : 'The answer was not shown because it failed a check. The facts above are what DevForge measured.'
    );
  }

  /*
   * spec: { title, task: () => Promise<task|null>, reveal?: () => void }. reveal shows where the
   * evidence comes from (the element on the page). Returns the card element; work starts at once.
   */
  function open(spec) {
    const root = h('div', { class: 'card ai-card', role: 'region', 'aria-label': spec.title });
    const facts = h('div', null, loading('Reading the evidence'));
    const live = h('div', { class: 'ai-status', role: 'status' });
    const body = h('div');
    const verdict = h('div', { class: 'ai-verdict' });
    const prov = h('div', { class: 'ai-prov sev-info' });
    const extra = h('div');
    const buttons = h('div', { class: 'row ai-buttons' });
    root.append(h('div', { class: 'ai-title' }, spec.title), facts, live, body, verdict, prov, buttons, extra);

    let task = null;
    let got = null; // { engine, answer, result, ms, masked, trimmed, raw, sent }
    let ctrl = null;
    // Each answer (asked or pasted) gets a number; a slower one that was replaced writes nothing.
    let run = 0;

    const setLive = (...kids) => clear(live).append(...kids);

    function finish(r) {
      got = r;
      clear(body);
      if (r.answer) {
        body.append(answerBox(r.answer, r.result, r.sent));
        verdict.textContent = DFAIReport.verdictLine(r.result);
        verdict.className = 'ai-verdict ai-v-' + r.result.verdict;
        const where = r.engine === 'chat' ? 'Reply from a chat site · checked on this device' : DFAIReport.ENGINE_NAMES[r.engine] + ' · on this device';
        const parts = [where, 'gate ' + DFAIGate.VERSION];
        if (r.ms != null) parts.push((r.ms / 1000).toFixed(1) + ' s');
        if (r.masked) parts.push(plural(r.masked, 'value') + ' masked');
        if (r.trimmed) parts.push('some page text left out to fit');
        prov.textContent = parts.join(' · ');
      }
      drawButtons();
    }

    function failed(r) {
      clear(body).append(h('div', { class: 'ai-answer sev-warn' }, DFAIEngine.MESSAGES[r.error] || DFAIEngine.MESSAGES.failed, r.detail ? ' (' + r.detail + ')' : ''));
    }

    async function ask(engineId) {
      const me = ++run;
      ctrl = new AbortController();
      onLeave(() => ctrl && ctrl.abort());
      const name = DFAIReport.ENGINE_NAMES[engineId];
      setLive(h('span', { class: 'spin' }), ' Asking ' + name + ' on this device… ', h('button', { on: { click: () => ctrl && ctrl.abort() } }, 'Stop'));
      const env = gateEnv();
      const res = await ENGINES[engineId].ask(task, {
        signal: ctrl.signal,
        // Streamed claims appear once they pass the checks that can run before the end.
        onView: (view) => {
          const p = me === run && DFAIReport.partial(view, task, env);
          if (!p) return;
          clear(body);
          if (DFAIReport.shown(p.verdict, strictness()) === 'answer') body.append(answerBox({ headline: view.headline, claims: view.claims }, p, task));
          else body.append(h('div', { class: 'sev-info' }, 'Checking the answer…'));
        },
      });
      if (me !== run) return;
      ctrl = null;
      setLive('');
      if (res.error || !res.answer) return failed(res);
      finish({ engine: engineId, answer: res.answer, result: DFAIGate.check(res.answer, res.task, env), ms: res.ms, masked: res.masked, trimmed: res.trimmed, raw: res.raw, sent: res.task });
    }

    // A reply pasted from a chat site, through the same gate.
    function checkPasted(text) {
      run++;
      if (ctrl) ctrl.abort();
      ctrl = null;
      setLive('');
      const rd = DFAIStream.reader();
      rd.push(text);
      const end = rd.end();
      if (!end.answer) {
        got = null;
        verdict.textContent = prov.textContent = '';
        drawButtons();
        clear(body).append(h('div', { class: 'ai-answer sev-warn' }, 'The reply could not be read: ' + end.error + '. Ask the chat for the JSON answer the prompt describes.'));
        return;
      }
      finish({ engine: 'chat', answer: end.answer, result: DFAIGate.check(end.answer, task, gateEnv()), raw: rd.text(), sent: task });
    }

    function checksBox() {
      const list = DFAIReport.checks(got.result, got.sent);
      const word = { true: '✓ passed', false: '✕ failed', null: '– not run' };
      const md = () =>
        DFAIReport.markdown({ title: spec.title, engine: got.engine, verdict: DFAIReport.verdictLine(got.result), list, claims: got.result.claims, seconds: got.ms != null ? +(got.ms / 1000).toFixed(1) : null });
      return h(
        'div',
        { class: 'ai-checks' },
        table(
          ['Check', 'Result', 'Details'],
          list.map((c) => [c.name, word[c.pass], c.details.join('; ') || '–'])
        ),
        h(
          'div',
          { class: 'row' },
          h(
            'button',
            {
              on: {
                click: async () => {
                  const t = await guardText(md(), 'checks.md');
                  if (t != null && (await copy(t))) toast('Copied the checks as Markdown');
                },
              },
            },
            'Copy as Markdown'
          )
        )
      );
    }

    function chatBox() {
      const site = h(
        'select',
        { 'aria-label': 'Chat site' },
        Object.entries(DFAI.PROVIDERS).map(([k, p]) => h('option', { value: k }, p.name))
      );
      const reply = h('textarea', { rows: 4, 'aria-label': 'Reply from the chat site', placeholder: 'Paste the reply here to check it' });
      const sendIt = async (open) => {
        const t = await guardText(DFAITasks.prompt(task).text, 'prompt');
        if (t == null) return;
        const copied = await copy(t);
        if (open) {
          const p = DFAI.launchPlan(site.value);
          await chrome.tabs.create({ url: p.url });
          status((copied ? 'Copied to clipboard. ' : 'Copying to the clipboard failed. ') + p.note, copied ? 'ok' : 'err');
        } else if (copied) toast('Prompt copied');
      };
      return h(
        'div',
        { class: 'ai-chat' },
        h('div', { class: 'sev-info' }, 'The prompt holds the evidence above and the page text it came from. DevForge sends it nowhere; the chat site gets it only when you paste it there.'),
        h(
          'div',
          { class: 'row' },
          site,
          h('button', { class: 'primary', on: { click: () => sendIt(true) } }, 'Copy & open'),
          h('button', { on: { click: () => sendIt(false) } }, 'Copy only')
        ),
        reply,
        h('div', { class: 'row' }, h('button', { on: { click: () => checkPasted(reply.value) } }, 'Check reply'))
      );
    }

    // One of the folding boxes under the buttons; the same button closes it.
    function toggle(btn, make) {
      const opening = btn.getAttribute('aria-expanded') !== 'true';
      for (const b of buttons.querySelectorAll('[aria-expanded]')) b.setAttribute('aria-expanded', 'false');
      clear(extra);
      if (opening) {
        btn.setAttribute('aria-expanded', 'true');
        extra.append(make());
      }
    }

    async function feedback() {
      const raw = (await chrome.storage.local.get(FEEDBACK_KEY))[FEEDBACK_KEY];
      return DFStored.aiFeedback(raw).value;
    }
    async function vote(v) {
      const key = DFAIReport.caseKey(task);
      const next = DFAIReport.vote(await feedback(), key, { vote: v, feature: task.feature, engine: got.engine, verdict: got.result.verdict, at: Date.now() });
      await chrome.storage.local.set({ [FEEDBACK_KEY]: next });
      drawButtons();
    }

    async function drawButtons() {
      const btn = (label, click, attrs) => h('button', { ...attrs, on: { click } }, label);
      const evidenceBtn = btn(
        'Evidence',
        (e) =>
          toggle(e.currentTarget, () =>
            h(
              'div',
              { class: 'ai-evlist' },
              h('ul', { class: 'ai-list' }, task.evidence.map((x) => h('li', null, h('b', null, x.id + ' '), x.text))),
              spec.reveal ? h('button', { on: { click: spec.reveal } }, 'Show the element on the page') : ''
            )
          ),
        { 'aria-expanded': 'false' }
      );
      const kids = [evidenceBtn];
      if (got) kids.push(btn('Checks', (e) => toggle(e.currentTarget, checksBox), { 'aria-expanded': 'false' }));
      kids.push(btn('Send to chat', (e) => toggle(e.currentTarget, chatBox), { 'aria-expanded': 'false' }));
      kids.push(btn('Save this case', saveCase));
      if (got) {
        const mine = (await feedback())[DFAIReport.caseKey(task)];
        const v = mine && mine.vote;
        kids.push(
          btn('👍', () => vote('up'), { 'aria-label': 'Good answer', 'aria-pressed': String(v === 'up') }),
          btn('👎', () => vote('down'), { 'aria-label': 'Bad answer', 'aria-pressed': String(v === 'down') })
        );
      }
      // Keep the open box's button open after a redraw.
      const was = buttons.querySelector('[aria-expanded="true"]');
      clear(buttons).append(...kids);
      if (was) for (const b of buttons.children) if (b.textContent === was.textContent) b.setAttribute('aria-expanded', 'true');
    }

    async function saveCase() {
      const payload = {
        version: 1,
        feature: task.feature,
        question: task.question,
        evidence: task.evidence,
        prompt: DFAITasks.prompt(task).text,
        strictness: strictness(),
        gateVersion: DFAIGate.VERSION,
      };
      if (got) Object.assign(payload, { engine: got.engine, answer: got.raw, verdict: got.result.verdict, reasons: got.result.reasons, claims: got.result.claims, ms: got.ms });
      await saveToWorkspace('ai-case', spec.title, payload);
    }

    (async () => {
      try {
        task = await spec.task();
        // Settings → AI, Explanation level: only the wording asked of the model changes, never the facts.
        if (task && DF.state.settings.aiLevel === 'expert') task = { ...task, level: 'expert' };
      } catch (e) {
        clear(facts).append(h('div', { class: 'sev-error' }, e.message || String(e)));
        return;
      }
      if (!task) {
        clear(facts).append(h('div', { class: 'sev-info' }, 'DevForge has no measurement for this yet.'));
        return;
      }
      clear(facts).append(factsBox(task));
      drawButtons();
      const env = await engineEnv();
      const first = DFAIRouter.route(task.feature, env).engines.find((id) => ENGINES[id]);
      if (first) return ask(first);
      // Only engines this build can run count: a pack the router knows of is no answer before M5 ships it.
      const runnable = Object.fromEntries(Object.entries(DFAIRouter.ENABLED).filter(([id]) => ENGINES[id]));
      const why = DFAIReport.noEngine(task.feature, env, runnable);
      setLive(h('span', { class: 'sev-info' }, (DFAIReport.NO_ENGINE[why] || DFAIEngine.MESSAGES[why] || "Chrome's built-in AI could not be checked.") + ' Send to chat asks a chat site you use instead.'));
    })().catch((e) => setLive(h('span', { class: 'sev-error' }, e.message || String(e))));

    return root;
  }

  /*
   * A button that opens the card under it and closes it again. place(card, button) puts the card on
   * the page and returns what to remove on close (the card, or a table row holding it).
   * attrs: other button attributes, such as class and aria-label.
   */
  function button(label, spec, place, attrs = {}) {
    let shown = null;
    return h(
      'button',
      {
        ...attrs,
        'aria-expanded': 'false',
        on: {
          click: (e) => {
            const b = e.currentTarget;
            const was = shown && shown.isConnected;
            if (shown) shown.remove();
            shown = null;
            b.setAttribute('aria-expanded', 'false');
            if (was) return;
            const card = open(typeof spec === 'function' ? spec() : spec);
            shown = place(card, b) || card;
            b.setAttribute('aria-expanded', 'true');
          },
        },
      },
      label
    );
  }

  // What on-device AI can do here, in words, for the Home card and Settings → AI.
  async function status() {
    const saveData = !!(navigator.connection && navigator.connection.saveData);
    return DFAIReport.aiStatus(await engineEnv(), { downloads: DF.state.settings.aiDownloads !== false, saveData });
  }

  return { open, button, ENGINES, engineEnv, status };
})();
