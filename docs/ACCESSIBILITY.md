# Accessibility: what is checked, and what is still manual

## Automated

`npm run a11y` (`e2e/a11y.js`, axe-core 4.14.0) loads the real extension in Chromium and scans every panel
listed in `panel/boot.js`, in the dark and light themes, at 1280 px and 360 px, in each panel's first
state. It fails on any serious or critical problem. Problems it found, each one fixed:

| Found | Fix |
| --- | --- |
| The command palette button's name did not contain its visible text (WCAG 2.5.3) | the name starts with the visible key, "Ctrl+K Command palette" (⌘K on a Mac) |
| No `main` landmark (`<main>` had `role=tabpanel`), and the tab strip lost its navigation role | `<main>` holds a `div[role=tabpanel]`; the tab strip is a real `<nav aria-label="Panels">` |
| Network rows faded to 75% opacity had 3.4 to 4.0:1 text | they are set in italics instead, at full strength |
| Dark-theme primary buttons were white on blue (3.0:1); light-theme accent, ok and warning colours on tinted backgrounds were 4.3:1 | dark text on the accent (6.4:1); darker accent, ok and warning colours (5:1 or more) |

`npm run e2e` also checks every panel at 320 px (WCAG 1.4.10 reflow): every control has a name, ids are
unique, there is no positive `tabindex` and no sideways scroll. It also covers the tab strip names and
icons, `aria-selected` values, `role=alert` on Owner and Security messages, focus going back to the field
after a rejected passphrase, `[hidden]`, and the narrow tab bar.

`npm run e2e:layout` opens every panel from 247 px to 1280 px in both densities. 247 px is the narrowest
side panel at 150% zoom. It fails when the panel scrolls sideways, text is cut by its box, controls
overlap, a word is split, a field hint is cut or a checkbox is squeezed.

The overflow menu's keyboard handling (arrows, Home/End, Esc, focus return) lives in `panel/boot.js`. No
automated test presses those keys yet.

`prefers-reduced-motion` is honoured in `sidepanel.css`.

## Not covered

* No screen reader has been run (NVDA, JAWS, VoiceOver, TalkBack). Axe cannot tell whether labels make
  sense when spoken, nor judge reading order or live-region politeness.
* Axe sees only the first state of each panel. Results tables, the Security report, an unlocked Owner tab,
  error and loading states are covered by the e2e checks above, not by axe.
* Contrast is computed for the theme colours and for what axe sees. Hover, focus, active and disabled
  colours and each badge were not measured one by one.
* Zoom above 150% and the operating system's text scaling were not tried in the real side panel.
* Touch-target sizes were not measured.
* The code of a file opened in the Sources tab holds only the lines on screen, so that long files stay fast.
  A screen reader gets the other lines as you scroll. Copying always takes the real text.
* Lines cut at 2,000 characters have a mark in the column of line numbers. A screen reader does not read it;
  it reads the note above the code instead. Code has no colours in a high-contrast (forced colours) mode.

## Manual checklist (about 20 minutes)

1. Without the mouse, reach the panel from the address bar, then use only Tab, Shift+Tab, the arrows,
   Enter and Esc to open each tab, the overflow menu, the command palette (Ctrl+K), Settings, the Security
   setup, a scan, a finding's details and the Owner tab. Focus is always visible and never stuck; Esc
   closes menus and dialogs and puts focus back.
2. With a screen reader, each tab announces its name and "selected", errors and scan progress are read
   out without moving focus, icon-only buttons have names, and a finding's severity is spoken as text.
3. Zoom the panel to 200% and set a 24 px minimum font size. Nothing is clipped and nothing scrolls
   sideways.
4. Turn on reduced motion and high contrast (forced colours). Nothing disappears.
5. Repeat in both themes.
