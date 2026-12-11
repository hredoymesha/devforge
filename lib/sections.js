// The Builder's section library. Each section is a tree (see lib/buildtree.js), the CSS for the live
// insert, and Tailwind classes on the same nodes for copying. The CSS reads its colours, radius and
// width from custom properties on the section, so matching a site's look only changes those values.
// No images and no web addresses: placeholders are drawn with CSS.
const DFSections = (() => {
  // Defaults for the custom properties. Tailwind classes use the nearest stock colours.
  const VARS = {
    '--dfb-accent': '#4f46e5', // indigo-600
    '--dfb-on-accent': '#ffffff',
    '--dfb-text': '#111827', // gray-900
    '--dfb-muted': '#4b5563', // gray-600
    '--dfb-bg': '#ffffff',
    '--dfb-surface': '#f9fafb', // gray-50
    '--dfb-border': '#e5e7eb', // gray-200
    '--dfb-radius': '8px', // rounded-lg
    '--dfb-btn-radius': 'var(--dfb-radius)', // buttons; a site with pill buttons sets its own
    '--dfb-width': '1120px',
    '--dfb-font': 'inherit',
  };

  // Shared by every section: the root resets what a page commonly sets on its own elements. The
  // shared rules sit inside :where() so a section's own rules win over them.
  const BASE = `.dfb{box-sizing:border-box;margin:0;padding:48px 20px;background:var(--dfb-bg);color:var(--dfb-text);font-family:var(--dfb-font);line-height:1.5;text-align:left}
.dfb *,.dfb *::before,.dfb *::after{box-sizing:border-box}
.dfb :where(h1,h2,h3,p,ul,ol,figure,blockquote){margin:0}
.dfb :where(ul){padding:0;list-style:none}
.dfb :where(a){color:inherit}
.dfb :where(h1,h2,h3,h4,h5,h6){color:inherit}
.dfb :where([class$="__inner"]){max-width:var(--dfb-width);margin:0 auto}
.dfb :where([class*="__btn"]){display:inline-block;padding:10px 18px;border-radius:var(--dfb-btn-radius);font-weight:600;text-decoration:none;border:1px solid var(--dfb-accent);cursor:pointer;font:inherit;font-weight:600}
.dfb :where([class*="__btn--primary"]){background:var(--dfb-accent);color:var(--dfb-on-accent)}
.dfb :where([class*="__btn--secondary"]){background:transparent;color:var(--dfb-accent)}
.dfb :where([class*="__title"]){font-size:clamp(24px,3vw,32px);line-height:1.2;font-weight:700}
.dfb :where([class*="__lead"]){margin-top:8px;color:var(--dfb-muted);max-width:640px}
.dfb :where([class*="__grid"]){display:grid;gap:24px;margin-top:32px;grid-template-columns:repeat(auto-fit,minmax(220px,1fr))}`;

  const LIBRARY = [
    {
      id: 'navbar',
      name: 'Navigation bar',
      about: 'Logo, three links and a button, in one row.',
      tree: {
        t: 'header',
        tw: 'bg-white px-5 py-4 border-b border-gray-200',
        k: [
          {
            t: 'div',
            c: 'inner',
            tw: 'mx-auto flex max-w-6xl flex-wrap items-center gap-6',
            k: [
              { t: 'a', c: 'brand', tw: 'text-lg font-bold text-gray-900 no-underline', a: { href: '#' }, k: ['Brand'] },
              {
                t: 'nav',
                c: 'links',
                tw: 'flex flex-1 flex-wrap gap-5',
                a: { 'aria-label': 'Main' },
                k: ['Product', 'Pricing', 'About'].map((x) => ({ t: 'a', c: 'link', tw: 'text-gray-600 no-underline hover:text-gray-900', a: { href: '#' }, k: [x] })),
              },
              { t: 'a', c: ['btn', 'btn--primary'], tw: 'rounded-lg bg-indigo-600 px-4 py-2 font-semibold text-white no-underline', a: { href: '#' }, k: ['Get started'] },
            ],
          },
        ],
      },
      css: `.dfb-navbar{padding:16px 20px;border-bottom:1px solid var(--dfb-border)}
.dfb-navbar__inner{display:flex;flex-wrap:wrap;align-items:center;gap:24px}
.dfb-navbar__brand{font-size:18px;font-weight:700;text-decoration:none}
.dfb-navbar__links{display:flex;flex:1;flex-wrap:wrap;gap:20px}
.dfb-navbar__link{color:var(--dfb-muted);text-decoration:none}
.dfb-navbar__link:hover{color:var(--dfb-text)}`,
    },
    {
      id: 'hero',
      name: 'Hero',
      about: 'A large heading, a short line of text and two buttons.',
      tree: {
        t: 'section',
        tw: 'bg-white px-5 py-20',
        k: [
          {
            t: 'div',
            c: 'inner',
            tw: 'mx-auto max-w-6xl',
            k: [
              { t: 'p', c: 'eyebrow', tw: 'text-sm font-semibold uppercase tracking-wide text-indigo-600', k: ['New'] },
              { t: 'h1', c: 'heading', tw: 'mt-2 max-w-3xl text-4xl font-bold leading-tight text-gray-900 sm:text-5xl', k: ['A clear headline that says what you offer'] },
              { t: 'p', c: 'lead', tw: 'mt-4 max-w-xl text-lg text-gray-600', k: ['One or two sentences that explain who it is for and why it helps.'] },
              {
                t: 'div',
                c: 'actions',
                tw: 'mt-8 flex flex-wrap gap-3',
                k: [
                  { t: 'a', c: ['btn', 'btn--primary'], tw: 'rounded-lg bg-indigo-600 px-5 py-3 font-semibold text-white no-underline', a: { href: '#' }, k: ['Get started'] },
                  { t: 'a', c: ['btn', 'btn--secondary'], tw: 'rounded-lg border border-indigo-600 px-5 py-3 font-semibold text-indigo-600 no-underline', a: { href: '#' }, k: ['Learn more'] },
                ],
              },
            ],
          },
        ],
      },
      css: `.dfb-hero{padding:80px 20px}
.dfb-hero__eyebrow{font-size:14px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--dfb-accent)}
.dfb-hero__heading{margin-top:8px;max-width:768px;font-size:clamp(32px,5vw,48px);line-height:1.15;font-weight:700}
.dfb-hero__lead{margin-top:16px;font-size:18px}
.dfb-hero__actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:32px}`,
    },
    {
      id: 'features',
      name: 'Feature grid',
      about: 'A heading and three short features side by side.',
      tree: {
        t: 'section',
        tw: 'bg-gray-50 px-5 py-16',
        k: [
          {
            t: 'div',
            c: 'inner',
            tw: 'mx-auto max-w-6xl',
            k: [
              { t: 'h2', c: 'title', tw: 'text-3xl font-bold text-gray-900', k: ['Why people choose it'] },
              { t: 'p', c: 'lead', tw: 'mt-2 max-w-xl text-gray-600', k: ['Three reasons, each in a sentence or two.'] },
              {
                t: 'div',
                c: 'grid',
                tw: 'mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3',
                k: [
                  ['Fast', 'Pages load quickly, even on slow connections.'],
                  ['Simple', 'Set it up in minutes, with no training.'],
                  ['Private', 'Your data stays with you.'],
                ].map(([h, p]) => ({
                  t: 'div',
                  c: 'item',
                  tw: 'rounded-lg border border-gray-200 bg-white p-6',
                  k: [
                    { t: 'span', c: 'mark', tw: 'block h-10 w-10 rounded-lg bg-indigo-600', a: { 'aria-hidden': 'true' } },
                    { t: 'h3', c: 'name', tw: 'mt-4 text-lg font-semibold text-gray-900', k: [h] },
                    { t: 'p', c: 'text', tw: 'mt-1 text-gray-600', k: [p] },
                  ],
                })),
              },
            ],
          },
        ],
      },
      css: `.dfb-features{background:var(--dfb-surface)}
.dfb-features__item{padding:24px;background:var(--dfb-bg);border:1px solid var(--dfb-border);border-radius:var(--dfb-radius)}
.dfb-features__mark{display:block;width:40px;height:40px;border-radius:var(--dfb-radius);background:var(--dfb-accent)}
.dfb-features__name{margin-top:16px;font-size:18px;font-weight:600}
.dfb-features__text{margin-top:4px;color:var(--dfb-muted)}`,
    },
    {
      id: 'cards',
      name: 'Card list',
      about: 'Three cards with a picture area, a title, a line of text and a link.',
      tree: {
        t: 'section',
        tw: 'bg-white px-5 py-16',
        k: [
          {
            t: 'div',
            c: 'inner',
            tw: 'mx-auto max-w-6xl',
            k: [
              { t: 'h2', c: 'title', tw: 'text-3xl font-bold text-gray-900', k: ['Latest articles'] },
              {
                t: 'div',
                c: 'grid',
                tw: 'mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3',
                k: ['First article title', 'Second article title', 'Third article title'].map((x) => ({
                  t: 'article',
                  c: 'card',
                  tw: 'overflow-hidden rounded-lg border border-gray-200 bg-white',
                  k: [
                    { t: 'div', c: 'media', tw: 'h-40 bg-gradient-to-br from-indigo-100 to-indigo-300', a: { role: 'img', 'aria-label': 'Picture placeholder' } },
                    {
                      t: 'div',
                      c: 'body',
                      tw: 'p-5',
                      k: [
                        { t: 'h3', c: 'name', tw: 'text-lg font-semibold text-gray-900', k: [x] },
                        { t: 'p', c: 'text', tw: 'mt-1 text-gray-600', k: ['A short summary of what this card links to.'] },
                        { t: 'a', c: 'more', tw: 'mt-3 inline-block font-semibold text-indigo-600 no-underline', a: { href: '#' }, k: ['Read more'] },
                      ],
                    },
                  ],
                })),
              },
            ],
          },
        ],
      },
      css: `.dfb-cards__card{overflow:hidden;background:var(--dfb-bg);border:1px solid var(--dfb-border);border-radius:var(--dfb-radius)}
.dfb-cards__media{height:160px;background:linear-gradient(135deg,color-mix(in srgb,var(--dfb-accent) 15%,#fff),color-mix(in srgb,var(--dfb-accent) 45%,#fff))}
.dfb-cards__body{padding:20px}
.dfb-cards__name{font-size:18px;font-weight:600}
.dfb-cards__text{margin-top:4px;color:var(--dfb-muted)}
.dfb-cards__more{display:inline-block;margin-top:12px;font-weight:600;color:var(--dfb-accent);text-decoration:none}`,
    },
    {
      id: 'pricing',
      name: 'Pricing',
      about: 'Three plans with a price, a short list and a button. The middle one stands out.',
      tree: {
        t: 'section',
        tw: 'bg-gray-50 px-5 py-16',
        k: [
          {
            t: 'div',
            c: 'inner',
            tw: 'mx-auto max-w-6xl',
            k: [
              { t: 'h2', c: 'title', tw: 'text-3xl font-bold text-gray-900', k: ['Plans and prices'] },
              { t: 'p', c: 'lead', tw: 'mt-2 max-w-xl text-gray-600', k: ['Start free. Upgrade when you need more.'] },
              {
                t: 'div',
                c: 'grid',
                tw: 'mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3',
                k: [
                  ['Starter', '$0', ['1 project', 'Basic support', 'Community forum'], false],
                  ['Team', '$19', ['10 projects', 'Email support', 'Shared workspace'], true],
                  ['Business', '$49', ['Unlimited projects', 'Priority support', 'Single sign-on'], false],
                ].map(([name, price, items, featured]) => ({
                  t: 'div',
                  c: featured ? ['plan', 'plan--featured'] : ['plan'],
                  tw: featured ? 'rounded-lg border-2 border-indigo-600 bg-white p-6 shadow-lg' : 'rounded-lg border border-gray-200 bg-white p-6',
                  k: [
                    { t: 'h3', c: 'name', tw: 'text-lg font-semibold text-gray-900', k: [name] },
                    { t: 'p', c: 'price', tw: 'mt-2 text-gray-600', k: [{ t: 'strong', c: 'amount', tw: 'text-4xl font-bold text-gray-900', k: [price] }, ' per month'] },
                    { t: 'ul', c: 'list', tw: 'mt-4 space-y-2 text-gray-600', k: items.map((x) => ({ t: 'li', c: 'point', tw: 'border-t border-gray-200 pt-2', k: [x] })) },
                    {
                      t: 'a',
                      c: ['btn', featured ? 'btn--primary' : 'btn--secondary'],
                      tw: featured ? 'mt-6 inline-block rounded-lg bg-indigo-600 px-5 py-3 font-semibold text-white no-underline' : 'mt-6 inline-block rounded-lg border border-indigo-600 px-5 py-3 font-semibold text-indigo-600 no-underline',
                      a: { href: '#' },
                      k: ['Choose ' + name],
                    },
                  ],
                })),
              },
            ],
          },
        ],
      },
      css: `.dfb-pricing{background:var(--dfb-surface)}
.dfb-pricing__plan{padding:24px;background:var(--dfb-bg);border:1px solid var(--dfb-border);border-radius:var(--dfb-radius)}
.dfb-pricing__plan--featured{border:2px solid var(--dfb-accent);box-shadow:0 10px 15px -3px rgba(0,0,0,.1)}
.dfb-pricing__name{font-size:18px;font-weight:600}
.dfb-pricing__price{margin-top:8px;color:var(--dfb-muted)}
.dfb-pricing__amount{font-size:36px;font-weight:700;color:var(--dfb-text)}
.dfb-pricing__list{margin-top:16px;color:var(--dfb-muted)}
.dfb-pricing__point{padding-top:8px;margin-top:8px;border-top:1px solid var(--dfb-border)}
.dfb-pricing .dfb-pricing__btn{margin-top:24px}`,
    },
    {
      id: 'testimonial',
      name: 'Testimonial',
      about: 'One quote with the name and role of the person who said it.',
      tree: {
        t: 'section',
        tw: 'bg-white px-5 py-16',
        k: [
          {
            t: 'div',
            c: 'inner',
            tw: 'mx-auto max-w-6xl',
            k: [
              {
                t: 'figure',
                c: 'quote',
                tw: 'mx-auto max-w-2xl text-center',
                k: [
                  { t: 'blockquote', c: 'text', tw: 'text-2xl font-medium leading-snug text-gray-900', k: [{ t: 'p', k: ['“It saved our team hours every week, and it was easy to start.”'] }] },
                  {
                    t: 'figcaption',
                    c: 'who',
                    tw: 'mt-6 text-gray-600',
                    k: [{ t: 'strong', c: 'name', tw: 'block font-semibold text-gray-900', k: ['Alex Morgan'] }, { t: 'span', c: 'role', tw: 'text-sm', k: ['Head of Design, Example Co.'] }],
                  },
                ],
              },
            ],
          },
        ],
      },
      css: `.dfb-testimonial__quote{max-width:672px;margin:0 auto;text-align:center}
.dfb-testimonial__text{font-size:24px;font-weight:500;line-height:1.35}
.dfb-testimonial__who{margin-top:24px;color:var(--dfb-muted)}
.dfb-testimonial__name{display:block;font-weight:600;color:var(--dfb-text)}`,
    },
    {
      id: 'faq',
      name: 'Questions and answers',
      about: 'Four questions that open to show their answer.',
      tree: {
        t: 'section',
        tw: 'bg-white px-5 py-16',
        k: [
          {
            t: 'div',
            c: 'inner',
            tw: 'mx-auto max-w-3xl',
            k: [
              { t: 'h2', c: 'title', tw: 'text-3xl font-bold text-gray-900', k: ['Questions and answers'] },
              {
                t: 'div',
                c: 'list',
                tw: 'mt-8 divide-y divide-gray-200 border-y border-gray-200',
                k: [
                  ['How long does setup take?', 'Most people are done in under ten minutes.'],
                  ['Can I cancel at any time?', 'Yes. Your plan stays active until the end of the month.'],
                  ['Is there a free plan?', 'Yes, with one project and community support.'],
                  ['Where is my data kept?', 'On servers in the region you choose when you sign up.'],
                ].map(([q, a]) => ({
                  t: 'details',
                  c: 'item',
                  tw: 'py-4',
                  k: [
                    { t: 'summary', c: 'question', tw: 'cursor-pointer font-semibold text-gray-900', k: [q] },
                    { t: 'p', c: 'answer', tw: 'mt-2 text-gray-600', k: [a] },
                  ],
                })),
              },
            ],
          },
        ],
      },
      css: `.dfb-faq__inner{max-width:768px}
.dfb-faq__list{margin-top:32px;border-top:1px solid var(--dfb-border)}
.dfb-faq__item{padding:16px 0;border-bottom:1px solid var(--dfb-border)}
.dfb-faq__question{cursor:pointer;font-weight:600}
.dfb-faq__answer{margin-top:8px;color:var(--dfb-muted)}`,
    },
    {
      id: 'contact',
      name: 'Contact form',
      about: 'Name, email and message fields with a Send button. On the page it does not send anything.',
      tree: {
        t: 'section',
        tw: 'bg-gray-50 px-5 py-16',
        k: [
          {
            t: 'div',
            c: 'inner',
            tw: 'mx-auto max-w-xl',
            k: [
              { t: 'h2', c: 'title', tw: 'text-3xl font-bold text-gray-900', k: ['Get in touch'] },
              { t: 'p', c: 'lead', tw: 'mt-2 text-gray-600', k: ['We usually reply within one working day.'] },
              {
                t: 'form',
                c: 'form',
                tw: 'mt-8 grid gap-4',
                k: [
                  ['Name', { t: 'input', c: 'input', tw: 'mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2', a: { type: 'text', name: 'name', autocomplete: 'name', required: true } }],
                  ['Email', { t: 'input', c: 'input', tw: 'mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2', a: { type: 'email', name: 'email', autocomplete: 'email', required: true } }],
                  ['Message', { t: 'textarea', c: 'input', tw: 'mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2', a: { name: 'message', rows: '5', required: true } }],
                ]
                  .map(([label, field]) => ({ t: 'label', c: 'field', tw: 'block font-medium text-gray-900', k: [label, field] }))
                  .concat([{ t: 'button', c: ['btn', 'btn--primary'], tw: 'justify-self-start rounded-lg bg-indigo-600 px-5 py-3 font-semibold text-white', a: { type: 'submit' }, k: ['Send message'] }]),
              },
            ],
          },
        ],
      },
      css: `.dfb-contact{background:var(--dfb-surface)}
.dfb-contact__inner{max-width:576px}
.dfb-contact__form{display:grid;gap:16px;margin-top:32px}
.dfb-contact__field{display:block;font-weight:500}
.dfb-contact__input{display:block;width:100%;margin-top:4px;padding:8px 12px;font:inherit;color:var(--dfb-text);background:var(--dfb-bg);border:1px solid var(--dfb-border);border-radius:var(--dfb-radius)}
.dfb-contact__btn{justify-self:start}`,
    },
    {
      id: 'footer',
      name: 'Footer',
      about: 'Company name, two columns of links and a copyright line.',
      tree: {
        t: 'footer',
        tw: 'border-t border-gray-200 bg-white px-5 py-12',
        k: [
          {
            t: 'div',
            c: 'inner',
            tw: 'mx-auto max-w-6xl',
            k: [
              {
                t: 'div',
                c: 'cols',
                tw: 'grid gap-8 sm:grid-cols-3',
                k: [
                  {
                    t: 'div',
                    c: 'col',
                    tw: 'min-w-0',
                    k: [
                      { t: 'p', c: 'brand', tw: 'font-bold text-gray-900', k: ['Brand'] },
                      { t: 'p', c: 'text', tw: 'mt-2 text-sm text-gray-600', k: ['A line about the company.'] },
                    ],
                  },
                  ...[
                    ['Product', ['Features', 'Pricing', 'Updates']],
                    ['Company', ['About', 'Careers', 'Contact']],
                  ].map(([h, links]) => ({
                    t: 'div',
                    c: 'col',
                    tw: 'min-w-0',
                    k: [
                      { t: 'p', c: 'heading', tw: 'font-semibold text-gray-900', k: [h] },
                      { t: 'ul', c: 'links', tw: 'mt-2 space-y-1 text-sm', k: links.map((x) => ({ t: 'li', k: [{ t: 'a', c: 'link', tw: 'text-gray-600 no-underline hover:text-gray-900', a: { href: '#' }, k: [x] }] })) },
                    ],
                  })),
                ],
              },
              { t: 'p', c: 'legal', tw: 'mt-10 border-t border-gray-200 pt-6 text-sm text-gray-600', k: ['© Your company. All rights reserved.'] },
            ],
          },
        ],
      },
      css: `.dfb-footer{padding:48px 20px;border-top:1px solid var(--dfb-border)}
.dfb-footer__cols{display:grid;gap:32px;grid-template-columns:repeat(auto-fit,minmax(180px,1fr))}
.dfb-footer__brand,.dfb-footer__heading{font-weight:700}
.dfb-footer__text,.dfb-footer__links{margin-top:8px;font-size:14px;color:var(--dfb-muted)}
.dfb-footer__link{color:var(--dfb-muted);text-decoration:none}
.dfb-footer__link:hover{color:var(--dfb-text)}
.dfb-footer__legal{margin-top:40px;padding-top:24px;border-top:1px solid var(--dfb-border);font-size:14px;color:var(--dfb-muted)}`,
    },
  ];

  const byId = (id) => LIBRARY.find((s) => s.id === id) || null;
  const varsCss = (vars) =>
    Object.entries(vars)
      .map(([k, v]) => k + ':' + v)
      .join(';');
  // Values read from a page end up inside CSS text, so only our own variable names are taken, and a
  // value that could close the declaration or the rule is left out.
  function safeVars(vars) {
    const out = {};
    for (const [k, v] of Object.entries(vars || {})) {
      if (!(k in VARS)) continue;
      const value = String(v).trim();
      if (!value || value.length > 200 || /[{};<>\\]|\/\*|url\(|@import|expression/i.test(value)) continue;
      out[k] = value;
    }
    return out;
  }
  // The CSS the page needs for one section: shared rules, the section's own rules, and its variables.
  function cssFor(id, vars) {
    const s = byId(id);
    if (!s) return '';
    return BASE + '\n' + s.css + '\n.dfb-' + id + '{' + varsCss({ ...VARS, ...safeVars(vars) }) + '}';
  }

  // Pages often style links with selectors heavier than one class (Wikipedia's skin uses
  // a:not([role=button])), which turned a section's button text into blue on blue. On the page, every
  // selector gets the weight of two ids that no element has, so the order between our own rules stays
  // as written. Copied code keeps the plain selectors.
  const HEAVY = ':not(#dfb-none):not(#dfb-none)';
  function splitTop(list) {
    const parts = [];
    let depth = 0;
    let from = 0;
    for (let i = 0; i < list.length; i++) {
      if (list[i] === '(' || list[i] === '[') depth++;
      else if (list[i] === ')' || list[i] === ']') depth--;
      else if (list[i] === ',' && !depth) {
        parts.push(list.slice(from, i));
        from = i + 1;
      }
    }
    return parts.concat(list.slice(from));
  }
  const weighted = (css, heavy = HEAVY) => css.replace(/(^|\})\s*([^{}]+)\{/g, (m, end, sel) => end + (end && '\n') + splitTop(sel).map((x) => x.trim().replace(/^(\.[\w-]+)/, '$1' + heavy)).join(',') + '{');
  // The CSS used when a section is put on the live page. Each kind brings the shared rules again, so a
  // kind's own rules get one id more: the shared rules of a kind placed later must not undo them (a hero
  // placed before a pricing table kept the shared 48px padding instead of its own 80px).
  function pageCssFor(id, vars) {
    const s = byId(id);
    if (!s) return '';
    return weighted(BASE) + '\n' + weighted(s.css + '\n.dfb-' + id + '{' + varsCss({ ...VARS, ...safeVars(vars) }) + '}', HEAVY + ':not(#dfb-none)');
  }

  return { LIBRARY, VARS, BASE, byId, cssFor, pageCssFor, safeVars };
})();
if (typeof module !== 'undefined') module.exports = DFSections;
