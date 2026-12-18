/*
 * The model packs DevForge Engine can download (plan section 3). Every file is pinned to a commit of its
 * Hugging Face repo, with its size and SHA-256, so the download (M5) can check each one before first
 * use. Pure data plus small helpers.
 *
 * Where the values come from (read 2026-12-18 from huggingface.co/api/models/<repo>/revision/<commit>):
 * - .onnx, .onnx_data and tokenizer.json: size and SHA-256 from the Git LFS pointer at that commit.
 * - the small .json and .jinja files: downloaded at that commit, matched to the commit's git blob id,
 *   then hashed.
 * - licence: the onnx-community Qwen repos state none, so it is taken from the base model's card; the
 *   Gemma and gpt-oss repos state Apache-2.0 themselves.
 * Files are the ones Transformers.js 4.3.2 asks for: config, generation config, tokenizer, tokenizer
 * config, chat template and the weights of one dtype.
 */
const DFModelPacks = (() => {
  const GiB = 1024 ** 3;
  const LICENCES = ['Apache-2.0', 'MIT'];

  // files: group -> [path, bytes, sha256]. 'text' is what a text answer needs; 'vision' is extra.
  const PACKS = [
    // CPU (WebAssembly). Opt-in, CSS explanations only (owner, 2026-12-16).
    {
      id: 'lite',
      name: 'Lite',
      model: 'Qwen3-0.6B',
      repo: 'onnx-community/Qwen3-0.6B-ONNX',
      commit: '79346d370dfae34801d26993fda9ae2372900fd0',
      dtype: 'int8',
      licence: 'Apache-2.0',
      base: 'Qwen/Qwen3-0.6B',
      needs: { webgpu: false },
      files: {
        text: [
          ['config.json', 912, '8a04114ba59cc42b47d804d35d1d5c61d746ae4634f41f796768c6e302d39b9e'],
          ['generation_config.json', 219, '9e9e031ae8bca36eefcdcdd0b35d83c61baa01e31d68d5f5a961c9ca1a4b95bf'],
          ['tokenizer.json', 9117040, 'e7a95fce95bf5b0946d0ddb3f9d7caa030b7e850bbe92b0edb26bcf563e9f3d5'],
          ['tokenizer_config.json', 10369, '7c5194eecfd95a4dcbd6b4b502af785d2541fd65a388d1cae7ad43693c67b802'],
          ['chat_template.jinja', 4116, '87a2728cb8dc9fe424d624542f6060ec05a1d285ebbec578bb078900e33396b5'],
          ['onnx/model_int8.onnx', 617687478, 'd93222c672992a398eeea3a4a1ca025738efd9a18ba5f1691419ff8ae23a8e75'],
        ],
      },
    },
    {
      id: 'standard',
      name: 'Standard',
      model: 'Qwen3.5-2B',
      repo: 'onnx-community/Qwen3.5-2B-ONNX-OPT',
      commit: 'ed446636739bf426e73c5a00714fd8e010d36c21',
      dtype: 'q4f16',
      licence: 'Apache-2.0',
      base: 'Qwen/Qwen3.5-2B',
      needs: { webgpu: true },
      files: {
        text: [
          ['config.json', 2993, 'b028de63b0ed8b37107acaaf1475d40d6d4feb5721153674e7d1d0bdbfd0f258'],
          ['generation_config.json', 248, 'dc0cbe66543f310896469b7b1448af792f403293a1080baaf04d586c57b23e48'],
          ['tokenizer.json', 19226111, '89da80cc6689bef4d90cc1028249436975ffb0814618f1d93c65310e05801a9b'],
          ['tokenizer_config.json', 10069, '5dcac2c1306b11d1e18ec4c024a174bded2ca3178ce87b0aa590711696407f3d'],
          ['chat_template.jinja', 7755, '273d8e0e683b885071fb17e08d71e5f2a5ddfb5309756181681de4f5a1822d80'],
          ['onnx/decoder_model_merged_q4f16.onnx', 707377, 'c567d4d34dc97185e85bb40c9c30d6f73133858b1f8a32b90166b7fea4b653bf'],
          ['onnx/decoder_model_merged_q4f16.onnx_data', 1088892928, '06dd7841f90e5c4ecc029193a29478750ae9dcbfeaf8cfb223cf8b69cc5666d6'],
          ['onnx/embed_tokens_q4f16.onnx', 1064, '802a072ff21f540eda7f343aa71dbb0354c8859caaf34f09b3bf8117725d7de8'],
          ['onnx/embed_tokens_q4f16.onnx_data', 294010880, '650aa8eb39b7404ca2c908d78243c82b6fd88321feeb8fca175745806c6b3a81'],
        ],
        vision: [
          ['onnx/vision_encoder_q4f16.onnx', 394142, '2999a8fb031d394a0697c5413eb0bb624e45e4c3aacefd67524d4627679423d5'],
          ['onnx/vision_encoder_q4f16.onnx_data', 196945920, 'c54ed06141904a99fa05a9ffaf460ee05441d50dde54f784ec2ae71a43c58314'],
          ['preprocessor_config.json', 336, '6a970fd06f30e6943b3e2c14d5d3b42d49b06cf99b99103d56689bef462d90f8'],
          ['processor_config.json', 1300, '14932921ca485d458a04dafd8069fbb0a4505622a48208d19ed247115801385b'],
        ],
      },
    },
    {
      id: 'pro',
      name: 'Pro',
      model: 'Qwen3.5-4B',
      repo: 'onnx-community/Qwen3.5-4B-ONNX-OPT',
      commit: 'bb072268d0912bdc5cf4f41c8c6f53a03fd68624',
      dtype: 'q4f16',
      licence: 'Apache-2.0',
      base: 'Qwen/Qwen3.5-4B',
      needs: { webgpu: true, shaderF16: true, maxBufferSize: 2 * GiB },
      files: {
        text: [
          ['config.json', 3198, 'c6f9834460177e3821e035900320fa24bd11ad1c9f14bfe2e78e4398e38c4937'],
          ['generation_config.json', 248, 'dc0cbe66543f310896469b7b1448af792f403293a1080baaf04d586c57b23e48'],
          ['tokenizer.json', 19226111, '89da80cc6689bef4d90cc1028249436975ffb0814618f1d93c65310e05801a9b'],
          ['tokenizer_config.json', 10070, '2653056d02b8cf4452fa17e0048ec1d1504a2650d719ea0f928e0d216921f993'],
          ['chat_template.jinja', 7756, 'a4aee8afcf2e0711942cf848899be66016f8d14a889ff9ede07bca099c28f715'],
          ['onnx/decoder_model_merged_q4f16.onnx', 933554, '8f159924389ced435ff445b9aaf1604d7de7756961299568f106990415bedcbb'],
          ['onnx/decoder_model_merged_q4f16.onnx_data', 2065635328, '83a2b12931978d2a3577f1f1a19e7ec42b87a760e87567dd26313fd933dcddd3'],
          ['onnx/decoder_model_merged_q4f16.onnx_data_1', 367513600, 'fc1bb145d8839272a87c71e0cb4d34832a0d7bb4de06ab4fb74fea1aa6ddf7e5'],
          ['onnx/embed_tokens_q4f16.onnx', 1064, '0e5fe965e5575b6428b7dea82661ed09bf7abadf29450c279e46e8113745110e'],
          ['onnx/embed_tokens_q4f16.onnx_data', 367513600, 'fc1bb145d8839272a87c71e0cb4d34832a0d7bb4de06ab4fb74fea1aa6ddf7e5'],
        ],
        vision: [
          ['onnx/vision_encoder_q4f16.onnx', 394142, '68b093637448ec24a8f364546be8ce1d7ce6712b2c6df3de033e38382138ba32'],
          ['onnx/vision_encoder_q4f16.onnx_data', 198159360, 'c52931db472718a0b045b03487497e01b29a63028944bcc57019c20ef4ea15ff'],
          ['preprocessor_config.json', 336, '6a970fd06f30e6943b3e2c14d5d3b42d49b06cf99b99103d56689bef462d90f8'],
          ['processor_config.json', 1300, '14932921ca485d458a04dafd8069fbb0a4505622a48208d19ed247115801385b'],
        ],
      },
    },
    // Reads images; offered as an alternative to Pro.
    {
      id: 'provision',
      name: 'Pro Vision',
      model: 'Gemma 4 E2B',
      repo: 'onnx-community/gemma-4-E2B-it-ONNX',
      commit: '6f21c99d7e18237f8d2ce92aadfdbfeba877f63a',
      dtype: 'q4f16',
      licence: 'Apache-2.0',
      base: 'google/gemma-4-E2B-it',
      needs: { webgpu: true, shaderF16: true, maxBufferSize: 2 * GiB },
      files: {
        text: [
          ['config.json', 5549, '5494e6677d9e150ea20ba3101ae8a32b0f141004626f052725d8bf48991b9faa'],
          ['generation_config.json', 238, 'e6a0b50de21a511f15ac4857b7f227f68ee60ecb1f11255d07b75e0bdc60e155'],
          ['tokenizer.json', 19439251, '47bd35616c7c782aaca6ccf48c75f3461d5877170984b8836b375107d0a9f566'],
          ['tokenizer_config.json', 18590, '175c298b7bedbe83b3f2d6eecdc1fc9058cb4ff6d9f115c5990bc82d96336b9e'],
          ['chat_template.jinja', 16317, '781d10940fbc44be40064b5d43a056fc486c84ceaa55538226368b57314132bf'],
          ['onnx/decoder_model_merged_q4f16.onnx', 673231, '73c0f1fe04f9a3a048fb3319c0671b6cf0346bf33a3a8624c853bcffe01c24a4'],
          ['onnx/decoder_model_merged_q4f16.onnx_data', 1519700992, '3b27245a7396cb7039a4e4118bd2a8aa35106bae381522edf7c4867b5f22bb10'],
          ['onnx/embed_tokens_q4f16.onnx', 5621, 'd7ca53f6a169471b5699b2f57ee4c7aa2c73732b0152f3909e64b71384444825'],
          ['onnx/embed_tokens_q4f16.onnx_data', 1590689792, '024b199e6358ed42970f807686add5f9430d7e254ca7ce22fc9c83f015b9c517'],
        ],
        vision: [
          ['onnx/vision_encoder_q4f16.onnx', 189124, 'e0a4e48e519ade4eeddbb4cdadb812a7251aea871f7fb5f50576615fd3af22a3'],
          ['onnx/vision_encoder_q4f16.onnx_data', 99189440, '0835071d2c79c105f8e1b549b7f8dd8c9af07fa95f01ead2e7add280602d3c6d'],
          ['preprocessor_config.json', 43, '4457c6e8a09070d7d5d1cd983fbfb67ebafe602bd98120c3543a024f5d07056b'],
          ['processor_config.json', 1689, '32bdf45d2ad4cc29a0822ddd157a182de76644f0419a6228d151495256e9813c'],
        ],
      },
    },
    // Offered only when the user asks for it.
    {
      id: 'max',
      name: 'Max',
      model: 'gpt-oss-20b',
      repo: 'onnx-community/gpt-oss-20b-ONNX',
      commit: '0cb2c910963421423a6011d51dd0fef9d6e99f36',
      dtype: 'q4f16',
      licence: 'Apache-2.0',
      base: 'openai/gpt-oss-20b',
      needs: { webgpu: true, shaderF16: true, maxBufferSize: 4 * GiB, deviceMemory: 32, onRequest: true },
      files: {
        text: [
          ['config.json', 2096, 'dc54cf872c059cb8f510f38770176b29211d1d83a9bebb7de0d759fe77d80948'],
          ['generation_config.json', 175, '912bb474f36eb600f91a5a32f70f5dd2534313423adfc3d6726cb123e3b1de9d'],
          ['tokenizer.json', 27868174, '0614fe83cadab421296e664e1f48f4261fa8fef6e03e63bb75c20f38e37d07d3'],
          ['tokenizer_config.json', 21912, '340123c6e8ddb2261890ce879fe351d9cde7c9e458c7baee221454fa232dd2cb'],
          ['chat_template.jinja', 16545, 'f1c729996bbc0a5fce29a58b5f55d122ead5af96d3f56e4431f4a895cde556fc'],
          ['onnx/model_q4f16.onnx', 55192622, '5834cda2698332a02b1451a2935d10e7484b871bfa30c3a8b62cb72cc74e6a83'],
          ['onnx/model_q4f16.onnx_data', 2070839296, '2fb5a8564a09f6521e51b06f29384439b1285ccf9166533fceb4ed6af206aa7a'],
          ['onnx/model_q4f16.onnx_data_1', 2057011200, '0d3370b50d98413348135365c925b6af46346171693041c115d96f79c3f4fe21'],
          ['onnx/model_q4f16.onnx_data_2', 1974067200, 'ff26e086a3887371ac51a89aeac752cbe2dce20cec514a2190d54287d302b4d4'],
          ['onnx/model_q4f16.onnx_data_3', 2057011200, 'd4c49f1cb2f941bc5d457546c0b35707b518e0401d4dd9716238f45b7d6ef235'],
          ['onnx/model_q4f16.onnx_data_4', 1974067200, '3619260fcfd26b367cd886f1d21a24332f111ded159ca388b7e0d8f1026b414e'],
          ['onnx/model_q4f16.onnx_data_5', 2096824320, '4848013f1019367d427e5802c58b0adeb4f5cae31e1ff639fa39f9e70ef6660c'],
          ['onnx/model_q4f16.onnx_data_6', 339033600, '74f352935e9af66748ad0afe803aee88f94735865ac3a6ff3f3380885fb1c18c'],
        ],
      },
    },
  ];

  const byId = (id) => PACKS.find((p) => p.id === id) || null;
  // No download address is built here yet. The download (M5) adds it, with huggingface.co on the
  // privacy test's list and in PRIVACY.md, once the owner has said yes to downloads.

  // The files to fetch for the given groups. A file whose bytes another file already has (the Pro decoder
  // keeps a copy of the embeddings) is listed once per path but marked `same` so it is fetched once.
  function files(pack, groups = ['text']) {
    const seen = new Map();
    const out = [];
    for (const g of groups) {
      for (const [path, size, sha256] of pack.files[g] || []) {
        const f = { path, size, sha256 };
        if (seen.has(sha256)) f.same = seen.get(sha256);
        else seen.set(sha256, path);
        out.push(f);
      }
    }
    return out;
  }
  // Bytes to download: each distinct file once.
  const downloadBytes = (pack, groups) => files(pack, groups).reduce((n, f) => n + (f.same ? 0 : f.size), 0);

  return { PACKS, LICENCES, GiB, byId, files, downloadBytes };
})();
if (typeof module !== 'undefined') module.exports = DFModelPacks;
