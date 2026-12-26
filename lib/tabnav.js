/*
 * What a tabs.onUpdated change means for the page DevForge works on. Chrome reports a click on an
 * in-page #link, history.pushState and a real reload all as status "loading" (seen in 158 and 159),
 * so the panel must not take every one as a new page: that cleared the selection and the AI card.
 *   'hash'    the address changed only in its #part: the same document, nothing to reset
 *   'unknown' no address in the change: a reload, or the same #link again; ask the page
 *   'page'    another address: usually a new document, but an app that calls pushState keeps its own
 *   'none'    not the start of a load
 */
const DFTabNav = (() => {
  function base(url) {
    try {
      const u = new URL(url);
      u.hash = '';
      return u.href;
    } catch (_) {
      return null;
    }
  }

  function kind(before, change) {
    if (!change || change.status !== 'loading') return 'none';
    if (!change.url) return 'unknown';
    // Taking the #part away with location.href loads the page again, so a hash step must keep one.
    const was = base(before);
    if (was && change.url.includes('#') && base(change.url) === was) return 'hash';
    return 'page';
  }

  return { kind };
})();
if (typeof module !== 'undefined') module.exports = DFTabNav;
