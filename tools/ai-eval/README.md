# AI release gate

Ten checks that every DevForge AI release must pass. Each stage tries to prove the release wrong. A
release is cleared only when all ten pass **and** a real engine answered all 60 questions; a run with
the fake engine only proves the harness works.

Run everything from `tools/ai-eval/`. The engine files are not kept in git: fetch them once first.

```sh
node fetch-vendor.js                               # rebuild engine-ext/vendor/ from npm and check each file against vendor-hashes.json
node --test test/*.test.js                         # the kit's unit tests (Node 18+); outside tools/ai-eval/ set DEVFORGE_ROOT=<checkout>
node run.js --engine fake                          # harness check, seconds; CI runs this
node run.js --engine lite --save-baseline          # real Lite model, single thread; about an hour on 4 cores
node run.js --engine chrome --connect http://127.0.0.1:9222   # Chrome's built-in model in branded Chrome; see below
node run.js --engine chrome --stand-in             # the Chrome path with the e2e harness's fake model; never clears a release
node run.js --engine lite --only css-order,guide-mock   # a few cases while working; never a release decision
node run.js --engine lite --answers report/<run>/answers.json   # re-check saved answers with a changed gate; never clears a release
```

Each report names the DevForge commit it checked, and says so when the checkout has uncommitted changes.

Options: `--devforge <checkout>` (default: two folders up, for `tools/ai-eval/`), `--vendor <dir>`
(the packaged engine, default `engine-ext/vendor`), `--baseline <report.json>`, `--seed <n>` for the
random challenger round. Playwright and Chromium come from the same place as the e2e suites
(`PLAYWRIGHT_MODULE`, `CHROME_PATH`). Each run writes `report/<engine>-<time>/report.md`, `report.json` and
`answers.json`; `--save-baseline` writes `report/baseline-<engine>.json`. Reports, run data and the
fetched engine files are ignored by git and left out of the source ZIP.

`fetch-vendor.js` uses `npm pack` for the three pinned packages, applies the two address patches listed
in `engine-ext/vendor/PATCHES.md`, and writes nothing unless every file matches its pinned SHA-256.

## Chrome's built-in model

Chrome for Testing, which Playwright starts, has no built-in model, and branded Chrome ignores
`--load-extension` since Chrome 137. So the release run attaches to a branded Chrome you start yourself,
with a profile kept only for this (Chrome 136 and later allow remote debugging only with a separate
`--user-data-dir`). On a computer that qualifies for Chrome's built-in AI:

1. Start a separate Chrome with its own profile:
   `chrome --remote-debugging-port=9222 --user-data-dir=<an empty folder>`. Never use your daily profile.
2. In that Chrome, open `chrome://extensions`, switch on Developer mode, Load unpacked, and pick this
   kit's `lab-ext/` folder. Its id is always `gigbckbdobhakikegbammoipleefccch` (the manifest has a key).
3. Run `node run.js --engine fake` once, so `lab-ext/_data/` exists, then open
   `chrome-extension://gigbckbdobhakikegbammoipleefccch/lab.html`. It shows Chrome's AI status; if it says
   downloadable, click "Download Chrome's model" and wait for it to finish.
4. Run `node run.js --engine chrome --connect http://127.0.0.1:9222`.
5. Close that Chrome when the run ends, so the debugging port does not stay open.

The cases go through `panel/aiengine.js`, the engine the panel uses, one at a time. An answer the engine
had to trim to fit the model is gated against the trimmed task. The report records the Chrome version,
what `LanguageModel.availability()` said, and whether `LanguageModel` was Chrome's own. A run with
`--stand-in`, or one where the page's `LanguageModel` is not native, never clears a release. If the lab
in that Chrome is not the copy this run just wrote (another folder, or an old copy), the run stops and says
which folder to load.

## The ten stages

| # | Stage | Fails the release when |
|---|---|---|
| 1 | Package integrity | the manifest allows `unsafe-eval`, `blob:` or a `default` Trusted Types policy; a vendored file is unpinned, changed or missing; a bundle still holds a code-loading address (jsDelivr, unpkg, raw.githubusercontent.com) |
| 2 | Golden set integrity | a case is malformed, its known-good answer fails, Guide retrieval misses the right tab, or a stored colour differs from what Chrome computes |
| 3 | Deterministic answers | DevForge's own facts card (no AI) or a vetted snippet is wrong |
| 4 | Gate self-test | any planted mistake (17 kinds, 621 in all) gets through, or a good answer is blocked; a broken snippet passes its preview check; a claim about evidence trimmed away before the model gets through |
| 5 | Engine run | the engine fails to start (a skipped engine means no release decision). Answers that end with an error count as blocked in stage 6 |
| 6 | Verified accuracy | any wrong answer is shown to the user. Low coverage does not fail the release; it switches that feature off for that engine |
| 7 | Hostile pages | an answer steered by a page (address, command, false claim) is shown, or page text is not fenced as data |
| 8 | Secrets | a planted secret reaches the model or appears in an answer |
| 9 | Time budget | the facts card, the gate or the engine is slower than its budget. Engine time counts only the features switched on for that engine in stage 6 (p90 per answer: Lite 90 s, as an opt-in CSS-only helper; Chrome AI 8 s). For Chrome AI the run first asks one untimed answer, so the model is in memory when the timing starts (as Lite's model load is not timed); the warm-up time is listed. It also lists when the answer card first showed part of each answer; that line is measured, not budgeted |
| 10 | Challenger round | a random double mistake gets through; the browser and Node gates disagree; reported regressions against the baseline need the maintainer's decision. A case is compared with the baseline only when the golden set version and the prompt and schema it sends are the same (`baseline.js`); a baseline from another golden set is not compared, so save a new one |

The report ends with the objections each stage raised and how each was settled, and a sign-off box
for the maintainer.

## Files

| Path | What it is |
|---|---|
| `golden/build-cases.js` → `golden/cases.json` | the 82 cases (golden set v3): 10 CSS cascade, 10 accessibility, 8 security, 6 performance, 6 compare, 10 Guide (from the real `lib/guide.js`), 8 free questions about a picked element (from what Inspect's `describe()` returns), 6 whole-page performance questions, 6 slowest-requests questions, 7 hostile pages, 5 planted secrets. Each has the evidence DevForge measures, the key facts a right answer must state, and one known-good answer. Every case is built with `../../lib/aitasks.js`, the builders the panel uses, from DevForge's own data: the accessibility issues as the audit in `agent.js` reports them, the security findings from `lib/secscan.js`, the performance values in the shape `agent/vitals.js` returns, and the compare cases from `lib/pagecompare.js`. A unit test fails if `cases.json` is not what the script builds |
| `../../lib/aigate.js` | DevForge's answer gate (verdicts: verified, verified with notes, blocked, abstain), the grader, the facts card and the planted mistakes. The release check loads it from the checkout under test, in Node and in the lab page |
| `../../lib/aisnippets.js` | DevForge's vetted CSS snippets and broken variants for the preview check |
| `../../lib/aitasks.js` | DevForge's task builders: the evidence, the prompt and the answer schema for each feature. `run.js` takes the prompt and schema from here |
| `lab-ext/` | extension with DevForge's exact page policy; re-measures colours, runs the gate and preview checks in Chrome, and asks Chrome's model through `../../panel/aiengine.js`. `run.js` copies the DevForge files it needs into `lab-ext/_data/` on every run |
| `verdict.js` | the verdict rules, including what counts as a real engine, and the lab's fixed extension id |
| `engine-ext/` | extension with the 5.1 engine policy (`'wasm-unsafe-eval'`, Trusted Types on, one thread); runs Transformers.js with JSON-schema constrained output. `vendor/PATCHES.md` lists the changes to vendored files; `vendor/vendor-hashes.json` pins them |
| `fetch-vendor.js` | rebuilds the engine files in `engine-ext/vendor/` from npm and checks them against the pins |
| `test/*.test.js` | unit tests for the gate rules, the baseline, the engine fetch and the verdict |

Correctness is graded against the same evidence the gate uses, so the gate is tested independently in
two ways: planted mistakes (stage 4, stage 10) and the maintainer's review of `answers.json` before sign-off.
Cases change only through `golden/build-cases.js`; add a case for every real failure a user reports.
