// Vetted CSS snippets for common requests, and broken variants that the preview check must reject.
// DevForge shows these instead of model-written CSS for the same jobs.
const DFAISnippets = (() => {
  const VETTED = {
    center: [['display', 'flex'], ['justify-content', 'center'], ['align-items', 'center']],
    sticky: [['position', 'sticky'], ['top', '0']],
    srOnly: [['position', 'absolute'], ['width', '1px'], ['height', '1px'], ['padding', '0'], ['margin', '-1px'], ['overflow', 'hidden'], ['clip', 'rect(0, 0, 0, 0)'], ['white-space', 'nowrap'], ['border', '0']],
    ellipsis: [['white-space', 'nowrap'], ['overflow', 'hidden'], ['text-overflow', 'ellipsis']],
    grid3: [['display', 'grid'], ['grid-template-columns', 'repeat(3, 1fr)'], ['gap', '16px']],
  };
  // Mistakes small models made in testing, and close relatives.
  const BROKEN = {
    center: [[['display', 'flex'], ['justify-content', 'center']], [['text-align', 'center']]],
    sticky: [[['position', 'fixed'], ['top', '0']], [['position', 'sticky']]],
    srOnly: [[['display', 'none']], [['visibility', 'hidden']], [['position', 'absolute'], ['left', '-9999px'], ['width', '200px']]],
    ellipsis: [[['text-overflow', 'ellipsis']], [['white-space', 'nowrap'], ['text-overflow', 'ellipsis']]],
    grid3: [[['display', 'grid'], ['grid-template-columns', 'repeat(auto-fit, minmax(16px, 1fr))'], ['gap', '16px']], [['display', 'flex'], ['gap', '16px']]],
  };
  return { VETTED, BROKEN };
})();
if (typeof module !== 'undefined') module.exports = DFAISnippets;
