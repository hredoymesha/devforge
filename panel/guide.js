// Guide: a plain-English manual inside the panel. The text lives in lib/guide.js.
registerTab('guide', 'Guide', async (v) => {
  const G = DFGuide;

  // A name written as [Name] in the text is a label in the panel. Draw it so it stands out.
  const rich = (text) =>
    G.parts(text).map((p) => (p.label ? h('b', { class: 'guide-label' }, p.label) : p.text));
  const list = (tag, items) => h(tag, null, ...items.map((t) => h('li', null, rich(t))));

  const sections = [
    ['guide-first', 'First 5 minutes'],
    ['guide-tabs', 'Every tab'],
    ['guide-problems', 'Common problems'],
    ['guide-privacy', 'Privacy'],
    ['guide-keys', 'Shortcuts'],
    ['guide-words', 'Glossary'],
  ];
  const jump = (id) => $('#' + id, v).scrollIntoView({ block: 'start' });

  const tabCard = (t) => {
    const c = G.CARDS.find((x) => x.id === t.id);
    if (!c) return h('div', { class: 'card' }, h('b', null, t.label), h('p', { class: 'sev-info' }, 'No guide text for this tab yet.'));
    return h(
      'details',
      { class: 'card guide-card', id: 'guide-tab-' + c.id },
      h('summary', null, icon(c.id, 14), ' ', c.name),
      h('p', null, rich(c.does)),
      h('h3', { class: 'guide-sub' }, 'How to use it'),
      list('ol', c.steps),
      h('h3', { class: 'guide-sub' }, 'What it cannot do'),
      h('p', null, rich(c.cannot)),
      c.id === 'guide' ? null : h('div', { class: 'row' }, h('button', { class: 'sec-mini', on: { click: () => show(c.id) } }, 'Open ' + c.name))
    );
  };

  // Ask the Guide: the answer card is built from the tab cards that share words with the question.
  // With no such card there is nothing to answer from, so the box says so instead.
  const askOut = h('div', { id: 'guide-answer' });
  const question = h('input', { id: 'guide-q', class: 'grow', type: 'search', placeholder: 'Where can I edit cookies?', 'aria-label': 'Question for the Guide', maxlength: 200 });
  const ask = (e) => {
    e.preventDefault();
    const q = question.value.trim();
    clear(askOut);
    if (!q) return askOut.append(h('div', { class: 'sev-info' }, 'Type a question first.'));
    if (!DFAITasks.matched(q, G.CARDS)) return askOut.append(h('div', { class: 'sev-info' }, 'No tab card has these words. Try other words, or read Every tab below.'));
    askOut.append(DFAICard.open({ title: 'Ask the Guide: ' + q, task: async () => DFAIEvidence.guide(q) }));
  };
  const askBox = h('form', { class: 'row guide-ask', on: { submit: ask } }, question, h('button', { id: 'guide-ask', type: 'submit' }, icon('ai', 13), ' Ask the Guide'));

  v.append(
    h(
      'div',
      { class: 'guide' },
      h('div', { class: 'home-hero' }, h('h2', null, 'How to use DevForge'), ...G.WHAT.map((t) => h('p', { class: 'sev-info' }, t))),
      askBox,
      askOut,
      h('nav', { class: 'row guide-jump', 'aria-label': 'Sections of this guide' }, ...sections.map(([id, label]) => h('button', { class: 'sec-mini', on: { click: () => jump(id) } }, label))),
      h('h2', { id: 'guide-first' }, 'First 5 minutes'),
      list('ol', G.FIRST_STEPS),
      DF.state.settings.seenWelcome
        ? h('div', { class: 'row' }, h('button', { id: 'guide-welcome-again', class: 'sec-mini', on: { click: () => { DF.state.settings.seenWelcome = false; saveSettings(); show('home'); } } }, 'Show the welcome card on Home again'))
        : '',
      h('h2', { id: 'guide-tabs' }, 'Every tab'),
      ...DF.tabs.map(tabCard),
      h('h2', { id: 'guide-problems' }, 'Common problems'),
      ...G.PROBLEMS.map((p) => h('details', { class: 'card guide-card' }, h('summary', null, p.q), h('p', null, rich(p.a)))),
      h('h2', { id: 'guide-privacy' }, 'Privacy: what stays on your computer'),
      list('ul', G.PRIVACY),
      h('h2', { id: 'guide-keys' }, 'Shortcuts'),
      h('dl', { class: 'guide-keys' }, ...G.SHORTCUTS.flatMap((s) => [h('dt', null, h('kbd', null, s.keys)), h('dd', null, s.does)])),
      h('h2', { id: 'guide-words' }, 'Glossary'),
      h('dl', { class: 'guide-words' }, ...G.GLOSSARY.flatMap((g) => [h('dt', null, g.term), h('dd', null, g.meaning)]))
    )
  );
});
