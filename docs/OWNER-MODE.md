# Owner mode

Owner mode is a passphrase chosen by whoever uses this browser profile. It protects a small amount of
sensitive local data, saves some repeated clicks when you work on several of your own sites, and shows the
detailed technical record of a scan. It is not a licence check, an account or proof of identity, and it does
not let a scan do more. Each section says which test covers it.

## 1. What it is

* The passphrase must be at least 12 characters and is refused when it is too repetitive or a common word.
  PBKDF2-SHA256 (600,000 iterations, a random 16-byte salt, NFKC-normalised input) turns it into 64 bytes.
  The first 32 are stored as a check value. The other 32 become an AES-GCM key that exists only while
  unlocked, as a non-extractable `CryptoKey` inside `DFOwnerSession`. Neither the passphrase nor the key is
  stored. (`lib/owner.js`)
* After 4 wrong tries, each further try waits: 30 s at first, doubling up to 15 min. The right passphrase is
  refused during the wait too. The counter is kept in extension storage, so anyone who can edit that storage
  can reset it.
* It locks after 5, 10 (the default), 30 or 60 idle minutes, when the panel closes, or when you click the
  Owner chip in the header or Lock now. Locking drops the key, the in-memory log and any scan approvals it
  gave.

## 2. What it protects

| Data | How | Test |
| --- | --- | --- |
| A scan's technical record (header values, probes, timings, request log, extension state) | sealed with AES-GCM under `ownerSealed`. While locked only the number of records shows. It is never part of the ordinary report. | e2e "Owner mode", `test/owner.test.js` |
| The list of sites you authorised | sealed under `ownerOrigins` | e2e "authorised sites" |
| Workspace items, if you turn this on: title, address and content | sealed one by one. Id, project, kind and date stay readable but are bound to the sealed part, so editing them breaks the item. Saving while locked is refused instead of writing plain data. Turning it off writes plain data back. An item can be 25 MB at most, measured after it is sealed, which makes it about a third larger. A new item over that is refused; one that is there already stays plain data, and the card names it. Reset leaves the sealed items in place, unreadable, instead of deleting them. | `test/wsseal.test.js`, e2e "Workspace encryption at rest" |
| An encrypted export ZIP, if you choose the Owner key for it | sealed with a key made from the Owner passphrase through HKDF, with a new salt per file. It opens offline in `tools/decrypt.html` with the Owner passphrase. See [EXPORTS.md](EXPORTS.md), Encrypted ZIP. | `test/encexport.test.js`, e2e "encrypted ZIP sealed with the Owner key" |
| Exports of technical data | redacted by default (host names, paths, header values, request log and cookie names removed). Each option adds one kind back. Headers that carry credentials are never exported. | `test/owner.test.js`, e2e |

## 3. What changes while it is unlocked

| | Locked or off | Unlocked |
| --- | --- | --- |
| Sites a scan may target | the tab you are on | the same. Owner mode adds no cross-site scanning. |
| "I own this site" tick on a public site | ticked once per browser session | filled in from your sealed list of authorised sites (exact origin and date) until it locks. You can untick it. |
| Advanced level on a public site | asks every time | still asks every time, because it sends the most requests |
| Request budget | Passive 3, Standard 60, Advanced 150; you can lower them | the same ceiling. The page agent refuses more than 200 requests or a pause under 100 ms (`HARD_MAX_REQUESTS`), whatever the panel asks. |
| Request rules: same origin, GET or HEAD, no cookies, no bodies, no redirects | enforced by `secRequest` in `agent/security.js` | the same. Tests try other origins, POST, `//host`, `data:`, `javascript:`, credentials, `..` and port changes. |
| Technical record | not collected | collected and sealed (on by default). It never holds cookie, storage or token values, secrets or response bodies. |
| Workspace | plain IndexedDB | sealed if you turn it on |
| Export | redacted | redacted by default; each kind of detail is its own tick, with a note |
| Encrypted export ZIP | a passphrase only | a passphrase, or the Owner key |
| Reset | a confirmation | a confirmation, plus typing `RESET` when sealed Workspace items exist |
| Browser permissions | asked per site or feature, from a click | unchanged; Owner mode asks for nothing |
| Browser pages (`chrome://`, the Web Store, other extensions, the PDF viewer) | out of reach | out of reach; Chrome decides this |

The idle time setting is not secret and is kept in `ownerPrefs`.

Some limits come from Chrome, not from DevForge: reading other origins without host permission, browser
pages, a page's CORS rules, closed shadow roots, `sidePanel.open()` and optional permissions needing a
click, and branded Chrome refusing unpacked extensions from the command line.

## 4. What it defends against, and what it does not

| Who | Result |
| --- | --- |
| A web page or its scripts | cannot reach `DFOwnerSession`, which lives in the extension page. The capture channel needs a secret and is tested against replay, forged key events, navigation and a page that replaces built-ins (see [SECURITY-MODEL.md](SECURITY-MODEL.md) §1). |
| Someone who copies the profile's files while it is locked | sees only sealed data. Each offline guess costs 600,000 PBKDF2 rounds; the passphrase is what protects it. |
| Someone at your browser while it is unlocked | can read everything Owner mode shows until it locks. Lock it when you leave. |
| Someone who can edit extension storage | can reset the try counter, remove the vault (Owner mode then shows "not set up") or delete sealed data, but cannot read or forge it |
| Someone who can change the extension's files, or run code in an unlocked extension page | not defended: such code could catch the passphrase or the key |
| Malware with memory or debugger access | not defended |
| A forgotten passphrase | there is no way back in to the technical records, authorised sites, sealed Workspace items or exports sealed with the Owner key |
| A false claim to own a site | cannot be detected; the tick is your statement |

Argon2 or scrypt would hold up better against GPUs than PBKDF2, but WebCrypto only offers PBKDF2. A WASM
version would put unreviewed code into a security feature, so PBKDF2 stays.

## 5. Not done or not tested

* There is no "scan these ten sites" runner; each scan covers the active tab.
* The try counter cannot be kept out of reach without a server.
* The idle lock was tested with a shortened timer, not with the real wait.
* Other browsers: see [BROWSER-SUPPORT.md](BROWSER-SUPPORT.md).
