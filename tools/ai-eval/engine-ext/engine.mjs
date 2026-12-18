// Answers every job in _data/jobs.json with the packaged engine, one at a time, single-threaded,
// constrained to the job's JSON schema. Results go to window.__results for the runner to collect.
const q = new URLSearchParams(location.search);
const MODEL = q.get('m') || 'onnx-community/Qwen3-0.6B-ONNX';
const DTYPE = q.get('d') || 'quantized';
window.__results = [];
try {
  const jobs = await (await fetch('_data/jobs.json')).json();
  const { AutoTokenizer, AutoModelForCausalLM, env } = await import('./vendor/transformers.min.js');
  const { StructuredOutputProcessor } = await import('./vendor/tjsso.js');
  env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL('vendor/ort/');
  env.backends.onnx.wasm.numThreads = 1;
  const t0 = performance.now();
  const tok = await AutoTokenizer.from_pretrained(MODEL);
  const model = await AutoModelForCausalLM.from_pretrained(MODEL, { device: 'wasm', dtype: DTYPE });
  window.__loadMs = performance.now() - t0;
  for (const j of jobs) {
    const start = performance.now();
    let raw = '', tokens = 0, promptTokens = 0, error = null;
    try {
      const inputs = tok.apply_chat_template([{ role: 'system', content: j.system }, { role: 'user', content: j.prompt }], { add_generation_prompt: true, enable_thinking: false, return_dict: true });
      promptTokens = inputs.input_ids.dims[1];
      const ids = await model.generate({ ...inputs, max_new_tokens: j.maxNew, do_sample: false, logits_processor: new StructuredOutputProcessor(tok, { type: 'json_schema', json_schema: j.schema }) });
      const fresh = ids.slice(null, [promptTokens, null]);
      tokens = fresh.dims[1];
      raw = tok.batch_decode(fresh, { skip_special_tokens: true })[0];
    } catch (e) {
      error = e.message;
    }
    let answer = null;
    try { answer = JSON.parse(raw); } catch (_) { /* left null: the gate blocks it */ }
    window.__results.push({ id: j.id, raw: raw.slice(0, 2000), answer, ms: performance.now() - start, tokens, promptTokens, error });
    document.title = 'progress ' + window.__results.length + '/' + jobs.length;
  }
} catch (e) {
  window.__fatal = e.message;
}
document.title = 'done';
