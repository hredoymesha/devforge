# Changes to vendored files

- transformers.min.js (@huggingface/transformers 4.3.2): the default ONNX Runtime path
  `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ft.versions.web}/dist/` is replaced by `./ort/`.
  DevForge sets `env.backends.onnx.wasm.wasmPaths` itself; the address must not stay in the package
  (Chrome Web Store "remote code" reviews flag such strings).
- tjsso.js (@huggingface/transformers-structured-output 4.3.2, dist/index.js): the bare import
  `"@huggingface/transformers"` is replaced by `"./transformers.min.js"` so it loads without a bundler.
- ort/ (onnxruntime-web 1.31.0-dev.20260914-8d85527a0, the version Transformers.js 4.3.2 pins):
  `ort-wasm-simd-threaded.asyncify.mjs` and `.wasm`, unchanged.

vendor-hashes.json holds the SHA-256 of every file after these changes; release stage 1 checks it.
