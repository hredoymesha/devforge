# Browser support: what is verified and what is not

Tested: Chrome for Testing 158 (the CI build), 116 (the lowest version the manifest allows) and 130. The
browser suites (`npm run e2e`, `e2e:features`, `e2e:exports`, `a11y`, `e2e:layout`) load the real
extension, drive the panel page and local test sites, and check what goes over the wire. The side
panel itself has also been opened with a real Ctrl+Shift+Y key press in Chrome for Testing and checked on screen.

Not tested: Google Chrome stable, Microsoft Edge, Brave, Opera, Vivaldi, Firefox and Safari. Loading an
extension in them is not automated, so do not read anything below as "supported".

## Why Firefox does not work today

This comes from reading the manifest and the code. Check MDN's current compatibility tables before acting
on it.

| DevForge uses | Firefox |
| --- | --- |
| `side_panel` and `chrome.sidePanel.open()` (the whole UI) | no such API; Firefox has `sidebar_action` / `sidebarAction`, which opens differently |
| `background.service_worker` (MV3) | Firefox MV3 uses `background.scripts` (an event page) and does not accept a service worker |
| `chrome.scripting.executeScript` with `world: 'MAIN'`, `registerContentScripts` with `world`, `runAt: 'document_start'`, `persistAcrossSessions` | partly supported in newer versions; `persistAcrossSessions` is Chromium only |
| `declarativeNetRequest` session rules with `initiatorDomains` | supported, but extension requests behave differently; the redirect guard has only been measured in Chromium |
| `host_permissions` (all sites, required since 4.1.1), `optional_permissions` (cookies), `chrome.permissions` | supported with differences; `minimum_chrome_version` is Chromium only |
| `chrome.cookies`, `chrome.storage.session`, `chrome.contextMenus`, `chrome.commands` | available |
| `chrome.tabs.captureVisibleTab` | available, with different permission rules |

A Firefox port would need a second manifest, a sidebar adapter, a background script and new measurements of
the capture handshake and the redirect guard. It would be a separate project with its own tests, so the
Chromium build is not put at risk.

## Other Chromium browsers

Edge, Brave and Opera share Chromium's extension platform and may run DevForge, but `chrome.sidePanel` and
the permission prompts differ by vendor and version. To test one, load the unpacked folder and run
`npm run e2e` with `CHROME_PATH` set to that browser, if it still accepts `--load-extension`. Branded Chrome
137 and newer ignores that flag, so use Chrome for Testing or Chromium there.

## Adding a browser to this page

1. Load the unpacked folder, open the panel and try each Home shortcut.
2. Run `CHROME_PATH=/path/to/browser npm run e2e`.
3. Write the version and the result here. Until then the browser stays "not tested".
