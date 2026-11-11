/** Curated local weight downloads. Installation and model quality are not inferred from catalog membership. */
export type DesktopModelCategory = 'general' | 'coding' | 'reasoning' | 'multilingual';
export interface DesktopModelCatalogEntry {
  id: string;
  tag: string;
  name: string;
  family: string;
  description: string;
  categories: DesktopModelCategory[];
  /** Verified registry download bytes, not a runtime RAM measurement. */
  downloadBytes: number;
  /** Conservative system RAM guidance; hardware, context and concurrency affect actual needs. */
  recommendedRamGb: number;
  license: string;
  licenseUrl: string;
  /** Reviewed licence-layer digests; automatic updates pause if the terms change. */
  licenseDigests?: string[];
  sourceUrl: string;
  notes?: string;
  minimumOllamaVersion?: string;
  manifestDigest?: string;
  /** The Office adapter currently accepts text, even for multimodal model families. */
  textOnly: true;
}
export interface DesktopModelPack {
  id: string;
  name: string;
  description: string;
  modelIds: string[];
}
export interface DesktopModelCatalogResponse {
  models: DesktopModelCatalogEntry[];
  packs: DesktopModelPack[];
  updatedAt: string;
}

// Registry metadata is maintained with source links; installed state always comes from local Ollama.
export const localModelCatalogUpdatedAt = '2026-11-11';
export const localModelCatalog: DesktopModelCatalogEntry[] = [
  {
    "id": "qwen3-0-6b",
    "tag": "qwen3:0.6b",
    "name": "Qwen3 0.6b",
    "family": "qwen3",
    "description": "Smoke tests and simple short tasks; previously verified actual local response. Not a dependable manager for complex work.",
    "categories": [
      "general"
    ],
    "downloadBytes": 522653767,
    "recommendedRamGb": 4,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/qwen3:0.6b/blobs/d18a5cc71b84",
    "sourceUrl": "https://ollama.com/library/qwen3:0.6b",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:7df6b6e09427a769808717c0a93cadc4ae99ed4eb8bf5ca557c90846becea435",
    "textOnly": true,
    "licenseDigests": [
      "sha256:d18a5cc71b84bc4af394a31116bd3932b42241de70c77d2b76d69a314ec8aa12"
    ]
  },
  {
    "id": "qwen3-1-7b",
    "tag": "qwen3:1.7b",
    "name": "Qwen3 1.7b",
    "family": "qwen3",
    "description": "Small general assistant; a practical step above the smoke-test model.",
    "categories": [
      "general",
      "multilingual"
    ],
    "downloadBytes": 1359293444,
    "recommendedRamGb": 8,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/qwen3:1.7b/blobs/d18a5cc71b84",
    "sourceUrl": "https://ollama.com/library/qwen3:1.7b",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:8f68893c685c3ddff2aa3fffce2aa60a30bb2da65ca488b61fff134a4d1730e7",
    "textOnly": true,
    "licenseDigests": [
      "sha256:d18a5cc71b84bc4af394a31116bd3932b42241de70c77d2b76d69a314ec8aa12"
    ]
  },
  {
    "id": "qwen3-4b-instruct-2507-q4-k-m",
    "tag": "qwen3:4b-instruct-2507-q4_K_M",
    "name": "Qwen3 4b-instruct-2507-q4_K_M",
    "family": "qwen3",
    "description": "Non-thinking instruction variant; useful for direct office summaries and routine text work.",
    "categories": [
      "general",
      "multilingual"
    ],
    "downloadBytes": 2497293803,
    "recommendedRamGb": 16,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/qwen3:4b-instruct-2507-q4_K_M/blobs/d18a5cc71b84",
    "sourceUrl": "https://ollama.com/library/qwen3:4b-instruct-2507-q4_K_M",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:0edcdef34593eac1aa2be9c7d06c432dcf81945adca5eca2f27662c18f168ba0",
    "textOnly": true,
    "licenseDigests": [
      "sha256:d18a5cc71b84bc4af394a31116bd3932b42241de70c77d2b76d69a314ec8aa12"
    ]
  },
  {
    "id": "qwen3-8b",
    "tag": "qwen3:8b",
    "name": "Qwen3 8b",
    "family": "qwen3",
    "description": "Larger general/reasoning model; CPU responses can be slow.",
    "categories": [
      "general",
      "reasoning",
      "multilingual"
    ],
    "downloadBytes": 5225388164,
    "recommendedRamGb": 24,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/qwen3:8b/blobs/d18a5cc71b84",
    "sourceUrl": "https://ollama.com/library/qwen3:8b",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:500a1f067a9f782620b40bee6f7b0c89e17ae61f686b92c24933e4ca4b2b8b41",
    "textOnly": true,
    "licenseDigests": [
      "sha256:d18a5cc71b84bc4af394a31116bd3932b42241de70c77d2b76d69a314ec8aa12"
    ]
  },
  {
    "id": "qwen3-5-0-8b",
    "tag": "qwen3.5:0.8b",
    "name": "Qwen3.5 0.8b",
    "family": "qwen3.5",
    "description": "Current small Qwen3.5 option; download includes projector and draft, not only0.8B weights. App can currently use text only.",
    "categories": [
      "general",
      "multilingual"
    ],
    "downloadBytes": 1322069277,
    "recommendedRamGb": 8,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/qwen3.5:0.8b/blobs/50cbab8a892c",
    "sourceUrl": "https://ollama.com/library/qwen3.5:0.8b",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:de63045f29755d4721c09d54c9b45c2dadb644f4fd7d604d4cac90d96049971c",
    "textOnly": true,
    "minimumOllamaVersion": "0.30.0",
    "licenseDigests": [
      "sha256:50cbab8a892c5f2993b8c7351a99182507472def3b1374558308605d99b86b32"
    ]
  },
  {
    "id": "qwen3-5-2b-q4-k-m",
    "tag": "qwen3.5:2b-q4_K_M",
    "name": "Qwen3.5 2b-q4_K_M",
    "family": "qwen3.5",
    "description": "Balanced recent small model; select this explicit GGUF quantization. App image input is not implemented.",
    "categories": [
      "general",
      "multilingual"
    ],
    "downloadBytes": 1945781358,
    "recommendedRamGb": 8,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/qwen3.5:2b-q4_K_M/blobs/50cbab8a892c",
    "sourceUrl": "https://ollama.com/library/qwen3.5:2b-q4_K_M",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:1e2d21a4f03ab9e4a9c1976a4b7e88f21de61d65f2c5485d8fde8942be73f1e7",
    "textOnly": true,
    "minimumOllamaVersion": "0.30.0",
    "licenseDigests": [
      "sha256:50cbab8a892c5f2993b8c7351a99182507472def3b1374558308605d99b86b32"
    ]
  },
  {
    "id": "qwen3-5-4b-q4-k-m",
    "tag": "qwen3.5:4b-q4_K_M",
    "name": "Qwen3.5 4b-q4_K_M",
    "family": "qwen3.5",
    "description": "Suggested balanced recent model for a16GB computer; metadata verified, quality not benchmarked here.",
    "categories": [
      "general",
      "coding",
      "multilingual"
    ],
    "downloadBytes": 3324173934,
    "recommendedRamGb": 16,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/qwen3.5:4b-q4_K_M/blobs/50cbab8a892c",
    "sourceUrl": "https://ollama.com/library/qwen3.5:4b-q4_K_M",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:d8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04",
    "textOnly": true,
    "minimumOllamaVersion": "0.30.0",
    "licenseDigests": [
      "sha256:50cbab8a892c5f2993b8c7351a99182507472def3b1374558308605d99b86b32"
    ]
  },
  {
    "id": "qwen3-5-9b-q4-k-m",
    "tag": "qwen3.5:9b-q4_K_M",
    "name": "Qwen3.5 9b-q4_K_M",
    "family": "qwen3.5",
    "description": "Larger recent model for stronger hardware; no throughput promise on CPU.",
    "categories": [
      "general",
      "coding",
      "reasoning",
      "multilingual"
    ],
    "downloadBytes": 6550825550,
    "recommendedRamGb": 24,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/qwen3.5:9b-q4_K_M/blobs/50cbab8a892c",
    "sourceUrl": "https://ollama.com/library/qwen3.5:9b-q4_K_M",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:56671c2ab9385f9cfcb404638e32cd62d88e3501d44822208363c010179a3c90",
    "textOnly": true,
    "minimumOllamaVersion": "0.30.0",
    "licenseDigests": [
      "sha256:50cbab8a892c5f2993b8c7351a99182507472def3b1374558308605d99b86b32"
    ]
  },
  {
    "id": "qwen3-8-27b-q4-k-m",
    "tag": "qwen3.8:27b-q4_K_M",
    "name": "Qwen3.8 27b-q4_K_M",
    "family": "qwen3.8",
    "description": "Newest verified Qwen family in current library, high-memory optional tier. No small3.8 tag verified.",
    "categories": [
      "general",
      "coding",
      "reasoning",
      "multilingual"
    ],
    "downloadBytes": 17741872132,
    "recommendedRamGb": 48,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/qwen3.8:27b-q4_K_M/blobs/4c6a8e842ef0",
    "sourceUrl": "https://ollama.com/library/qwen3.8:27b-q4_K_M",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:25b843619e944cd0ae6069f94ff4e5e26a16e109ccbc0a66a0f05979ed70098e",
    "textOnly": true,
    "minimumOllamaVersion": "0.32.12",
    "licenseDigests": [
      "sha256:4c6a8e842ef0d8504549facfb03f1273a8d0022991519bc1888522cc1a5517d1"
    ]
  },
  {
    "id": "qwen2-5-coder-0-5b",
    "tag": "qwen2.5-coder:0.5b",
    "name": "Qwen2.5-coder 0.5b",
    "family": "qwen2.5-coder",
    "description": "Tiny code generation experiments; limited reliability on real multi-file work.",
    "categories": [
      "coding"
    ],
    "downloadBytes": 397821516,
    "recommendedRamGb": 4,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/qwen2.5-coder:0.5b/blobs/832dd9e00a68",
    "sourceUrl": "https://ollama.com/library/qwen2.5-coder:0.5b",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:4ff64a7f502a08b7616edb8ca0a79eb1853fc363d842b7df4b46915d11a3fb09",
    "textOnly": true,
    "licenseDigests": [
      "sha256:832dd9e00a68dd83b3c3fb9f5588dad7dcf337a0db50f7d9483f310cd292e92e"
    ]
  },
  {
    "id": "qwen2-5-coder-1-5b",
    "tag": "qwen2.5-coder:1.5b",
    "name": "Qwen2.5-coder 1.5b",
    "family": "qwen2.5-coder",
    "description": "Small dedicated code model for straightforward snippets and explanations.",
    "categories": [
      "coding"
    ],
    "downloadBytes": 986062089,
    "recommendedRamGb": 8,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/qwen2.5-coder:1.5b/blobs/832dd9e00a68",
    "sourceUrl": "https://ollama.com/library/qwen2.5-coder:1.5b",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:d7372fd828518a4d38b1eb196c673c31a85f2ed302b3d1e406c4c2d1b64a0668",
    "textOnly": true,
    "licenseDigests": [
      "sha256:832dd9e00a68dd83b3c3fb9f5588dad7dcf337a0db50f7d9483f310cd292e92e"
    ]
  },
  {
    "id": "qwen2-5-coder-7b",
    "tag": "qwen2.5-coder:7b",
    "name": "Qwen2.5-coder 7b",
    "family": "qwen2.5-coder",
    "description": "Dedicated coding model with Apache2 license; code output is not proof that code was executed.",
    "categories": [
      "coding"
    ],
    "downloadBytes": 4683087561,
    "recommendedRamGb": 24,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/qwen2.5-coder:7b/blobs/832dd9e00a68",
    "sourceUrl": "https://ollama.com/library/qwen2.5-coder:7b",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364",
    "textOnly": true,
    "licenseDigests": [
      "sha256:832dd9e00a68dd83b3c3fb9f5588dad7dcf337a0db50f7d9483f310cd292e92e"
    ]
  },
  {
    "id": "qwen2-5-coder-14b",
    "tag": "qwen2.5-coder:14b",
    "name": "Qwen2.5-coder 14b",
    "family": "qwen2.5-coder",
    "description": "Heavier dedicated coding option; needs substantial RAM and patience on CPU.",
    "categories": [
      "coding"
    ],
    "downloadBytes": 8988124298,
    "recommendedRamGb": 24,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/qwen2.5-coder:14b/blobs/832dd9e00a68",
    "sourceUrl": "https://ollama.com/library/qwen2.5-coder:14b",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:9ec8897f747e246e970bc5cfdda85d22f1123dc2e3d34978a010a75968716849",
    "textOnly": true,
    "licenseDigests": [
      "sha256:832dd9e00a68dd83b3c3fb9f5588dad7dcf337a0db50f7d9483f310cd292e92e"
    ]
  },
  {
    "id": "qwen3-coder-30b-a3b-q4-k-m",
    "tag": "qwen3-coder:30b-a3b-q4_K_M",
    "name": "Qwen3-coder 30b-a3b-q4_K_M",
    "family": "qwen3-coder",
    "description": "High-memory MoE coding option.3B active parameters does not mean only3B weights need RAM. App does not gain tool execution from this badge.",
    "categories": [
      "coding"
    ],
    "downloadBytes": 18556700761,
    "recommendedRamGb": 48,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/qwen3-coder:30b-a3b-q4_K_M/blobs/d18a5cc71b84",
    "sourceUrl": "https://ollama.com/library/qwen3-coder:30b-a3b-q4_K_M",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:06c1097efce0431c2045fe7b2e5108366e43bee1b4603a7aded8f21689e90bca",
    "textOnly": true,
    "licenseDigests": [
      "sha256:d18a5cc71b84bc4af394a31116bd3932b42241de70c77d2b76d69a314ec8aa12"
    ]
  },
  {
    "id": "gemma4-e2b-it-q4-k-m",
    "tag": "gemma4:e2b-it-q4_K_M",
    "name": "Gemma4 e2b-it-q4_K_M",
    "family": "gemma4",
    "description": "Gemma4 with Apache2 license; effective2B naming does not describe total download size. GGUF CPU branch, not MLX.",
    "categories": [
      "general",
      "reasoning",
      "coding",
      "multilingual"
    ],
    "downloadBytes": 4587156505,
    "recommendedRamGb": 24,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/gemma4:e2b-it-q4_K_M/blobs/7339fa418c9a",
    "sourceUrl": "https://ollama.com/library/gemma4:e2b-it-q4_K_M",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:b37049369adfe3d2b653af0ab301a062ca5cbe96ace6aa0d3f2559ee9b563fc2",
    "textOnly": true,
    "minimumOllamaVersion": "0.30.9",
    "licenseDigests": [
      "sha256:7339fa418c9ad3e8e12e74ad0fd26a9cc4be8703f9c110728a992b193be85cb2"
    ]
  },
  {
    "id": "gemma4-e4b-it-q4-k-m",
    "tag": "gemma4:e4b-it-q4_K_M",
    "name": "Gemma4 e4b-it-q4_K_M",
    "family": "gemma4",
    "description": "Larger Gemma4 CPU option; text chat only in current adapter.",
    "categories": [
      "general",
      "reasoning",
      "coding",
      "multilingual"
    ],
    "downloadBytes": 6583656505,
    "recommendedRamGb": 24,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/gemma4:e4b-it-q4_K_M/blobs/7339fa418c9a",
    "sourceUrl": "https://ollama.com/library/gemma4:e4b-it-q4_K_M",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:dc35e8d9c6061baa6f0fa870975ab6932e2542b579b13ea0f199fa4bb7300c9c",
    "textOnly": true,
    "minimumOllamaVersion": "0.30.9",
    "licenseDigests": [
      "sha256:7339fa418c9ad3e8e12e74ad0fd26a9cc4be8703f9c110728a992b193be85cb2"
    ]
  },
  {
    "id": "gemma3-4b-it-q4-k-m",
    "tag": "gemma3:4b-it-q4_K_M",
    "name": "Gemma3 4b-it-q4_K_M",
    "family": "gemma3",
    "description": "Older Gemma choice with custom Gemma Terms; keep license distinction visible. Text only until image inputs are supported.",
    "categories": [
      "general",
      "multilingual"
    ],
    "downloadBytes": 3350272403,
    "recommendedRamGb": 16,
    "license": "Gemma-custom",
    "licenseUrl": "https://ollama.com/library/gemma3:4b-it-q4_K_M/blobs/dd084c7d92a3",
    "sourceUrl": "https://ollama.com/library/gemma3:4b-it-q4_K_M",
    "notes": "Custom Gemma Terms, including prohibited-use policy, redistribution/notice obligations; not Apache/MIT. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:68ceab7e468a31c988b44d5a4984a0e21f58c4f7158c6ce29c1804babac38df7",
    "textOnly": true,
    "minimumOllamaVersion": "0.30.0",
    "licenseDigests": [
      "sha256:dd084c7d92a3c1c14cc09ae77153b903fd2024b64a100a0cc8ec9316063d2dbc"
    ]
  },
  {
    "id": "phi4-mini-3-8b-q4-k-m",
    "tag": "phi4-mini:3.8b-q4_K_M",
    "name": "Phi-4-mini 3.8b-q4_K_M",
    "family": "phi4-mini",
    "description": "Hebrew is explicitly listed by Microsoft; a useful multilingual candidate, not a measured Hebrew-quality guarantee.",
    "categories": [
      "general",
      "multilingual",
      "reasoning"
    ],
    "downloadBytes": 2491876774,
    "recommendedRamGb": 16,
    "license": "MIT",
    "licenseUrl": "https://ollama.com/library/phi4-mini:3.8b-q4_K_M/blobs/fa8235e5b48f",
    "sourceUrl": "https://ollama.com/library/phi4-mini:3.8b-q4_K_M",
    "notes": "Commercial use permitted under MIT; retain copyright/license notice. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:78fad5d182a7c33065e153a5f8ba210754207ba9d91973f57dffa7f487363753",
    "textOnly": true,
    "licenseDigests": [
      "sha256:fa8235e5b48faca34e3ca98cf4f694ef08bd216d28b58071a1f85b1d50cb814d"
    ]
  },
  {
    "id": "phi4-mini-reasoning-3-8b-q4-k-m",
    "tag": "phi4-mini-reasoning:3.8b-q4_K_M",
    "name": "Phi-4-mini-reasoning 3.8b-q4_K_M",
    "family": "phi4-mini-reasoning",
    "description": "English-focused reasoning/math model; do not advertise it as a Hebrew specialist.",
    "categories": [
      "reasoning"
    ],
    "downloadBytes": 3152479391,
    "recommendedRamGb": 16,
    "license": "MIT",
    "licenseUrl": "https://ollama.com/library/phi4-mini-reasoning:3.8b-q4_K_M/blobs/fa8235e5b48f",
    "sourceUrl": "https://ollama.com/library/phi4-mini-reasoning:3.8b-q4_K_M",
    "notes": "Commercial use permitted under MIT; retain copyright/license notice. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:3ca8c2865ce91b6be853a25e56edfefa4f473db55a391611989b753ecf0fa419",
    "textOnly": true,
    "licenseDigests": [
      "sha256:fa8235e5b48faca34e3ca98cf4f694ef08bd216d28b58071a1f85b1d50cb814d"
    ]
  },
  {
    "id": "ministral-3-3b-instruct-2512-q4-k-m",
    "tag": "ministral-3:3b-instruct-2512-q4_K_M",
    "name": "Ministral-3 3b-instruct-2512-q4_K_M",
    "family": "ministral-3",
    "description": "Compact multilingual instruction model; Hebrew not expressly verified in source list.",
    "categories": [
      "general",
      "coding",
      "multilingual"
    ],
    "downloadBytes": 2953840808,
    "recommendedRamGb": 16,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/ministral-3:3b-instruct-2512-q4_K_M/blobs/43070e2d4e53",
    "sourceUrl": "https://ollama.com/library/ministral-3:3b-instruct-2512-q4_K_M",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:f04aa1c738f64e13c625b82ae92504fc0260fa6723b509ed1ece0fa188179b1d",
    "textOnly": true,
    "licenseDigests": [
      "sha256:43070e2d4e532684de521b885f385d0841030efa2b1a20bafb76133a5e1379c1"
    ]
  },
  {
    "id": "ministral-3-8b-instruct-2512-q4-k-m",
    "tag": "ministral-3:8b-instruct-2512-q4_K_M",
    "name": "Ministral-3 8b-instruct-2512-q4_K_M",
    "family": "ministral-3",
    "description": "Larger multilingual instruction model; app uses text only.",
    "categories": [
      "general",
      "coding",
      "multilingual"
    ],
    "downloadBytes": 6022236616,
    "recommendedRamGb": 24,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/ministral-3:8b-instruct-2512-q4_K_M/blobs/43070e2d4e53",
    "sourceUrl": "https://ollama.com/library/ministral-3:8b-instruct-2512-q4_K_M",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:1922accd5827ebe6829e536369195db25eaf664528dc66206d646ea3bb386b71",
    "textOnly": true,
    "licenseDigests": [
      "sha256:43070e2d4e532684de521b885f385d0841030efa2b1a20bafb76133a5e1379c1"
    ]
  },
  {
    "id": "granite4-350m",
    "tag": "granite4:350m",
    "name": "Granite4 350m",
    "family": "granite4",
    "description": "Very small baseline for basic classification or short summaries; not a complex autonomous worker.",
    "categories": [
      "general"
    ],
    "downloadBytes": 708458314,
    "recommendedRamGb": 8,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/granite4:350m/blobs/cfc7749b96f6",
    "sourceUrl": "https://ollama.com/library/granite4:350m",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:5eee845b49c4b72ef9e385463a1e2ea9f6f937e08b019f3bbecec12bc1927221",
    "textOnly": true,
    "licenseDigests": [
      "sha256:cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"
    ]
  },
  {
    "id": "granite4-1b",
    "tag": "granite4:1b",
    "name": "Granite4 1b",
    "family": "granite4",
    "description": "Default uses BF16 and downloads more than the3B quantized tag; do not sort sizes solely by parameter label.",
    "categories": [
      "general",
      "coding",
      "multilingual"
    ],
    "downloadBytes": 3267420327,
    "recommendedRamGb": 16,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/granite4:1b/blobs/cfc7749b96f6",
    "sourceUrl": "https://ollama.com/library/granite4:1b",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:26e4cb132798939e63dbeae925ff3dd999aeac034edebefd325b6c5ff44df58c",
    "textOnly": true,
    "licenseDigests": [
      "sha256:cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"
    ]
  },
  {
    "id": "granite4-3b",
    "tag": "granite4:3b",
    "name": "Granite4 3b",
    "family": "granite4",
    "description": "Enterprise-style instruction following and summarization. Listed languages do not explicitly include Hebrew.",
    "categories": [
      "general",
      "coding",
      "multilingual"
    ],
    "downloadBytes": 2099521385,
    "recommendedRamGb": 16,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/granite4:3b/blobs/cfc7749b96f6",
    "sourceUrl": "https://ollama.com/library/granite4:3b",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:89962fcc75239ac434cdebceb6b7e0669397f92eaef9c487774b718bc36a3e5f",
    "textOnly": true,
    "licenseDigests": [
      "sha256:cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"
    ]
  },
  {
    "id": "smollm2-135m",
    "tag": "smollm2:135m",
    "name": "SmolLM2 135m",
    "family": "smollm2",
    "description": "Minimal English-oriented experimentation option; very limited task quality.",
    "categories": [
      "general"
    ],
    "downloadBytes": 270898672,
    "recommendedRamGb": 4,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/smollm2:135m/blobs/58d1e17ffe51",
    "sourceUrl": "https://ollama.com/library/smollm2:135m",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:9077fe9d2ae1a4a41a868836b56b8163731a8fe16621397028c2c76f838c6907",
    "textOnly": true,
    "licenseDigests": [
      "sha256:58d1e17ffe5109a7ae296caafcadfdbe6a7d176f0bc4ab01e12a689b0499d8bd"
    ]
  },
  {
    "id": "smollm2-360m",
    "tag": "smollm2:360m",
    "name": "SmolLM2 360m",
    "family": "smollm2",
    "description": "Small English-oriented short-task model; avoid manager/reasoning promises.",
    "categories": [
      "general"
    ],
    "downloadBytes": 725566512,
    "recommendedRamGb": 4,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/smollm2:360m/blobs/58d1e17ffe51",
    "sourceUrl": "https://ollama.com/library/smollm2:360m",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:297281b699fc51376006233ca400cd664c4f7b80ed88a47ef084f1e4b089803b",
    "textOnly": true,
    "licenseDigests": [
      "sha256:58d1e17ffe5109a7ae296caafcadfdbe6a7d176f0bc4ab01e12a689b0499d8bd"
    ]
  },
  {
    "id": "smollm2-1-7b",
    "tag": "smollm2:1.7b",
    "name": "SmolLM2 1.7b",
    "family": "smollm2",
    "description": "Larger SmolLM2 instruction model; defaultQ8 tag is bigger than its Q4 alternatives.",
    "categories": [
      "general"
    ],
    "downloadBytes": 1820428533,
    "recommendedRamGb": 8,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/smollm2:1.7b/blobs/58d1e17ffe51",
    "sourceUrl": "https://ollama.com/library/smollm2:1.7b",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:cef4a1e09247f018ca0c482ad4c2ce1474aba5e87f245dacf97f07948d05d8b4",
    "textOnly": true,
    "licenseDigests": [
      "sha256:58d1e17ffe5109a7ae296caafcadfdbe6a7d176f0bc4ab01e12a689b0499d8bd"
    ]
  },
  {
    "id": "mistral-nemo-12b",
    "tag": "mistral-nemo:12b",
    "name": "Mistral Nemo 12b",
    "family": "mistral-nemo",
    "description": "Larger multilingual general model; Hebrew performance has not been verified.",
    "categories": [
      "general",
      "multilingual"
    ],
    "downloadBytes": 7071713227,
    "recommendedRamGb": 24,
    "license": "Apache-2.0",
    "licenseUrl": "https://ollama.com/library/mistral-nemo:12b/blobs/43070e2d4e53",
    "sourceUrl": "https://ollama.com/library/mistral-nemo:12b",
    "notes": "Commercial use permitted under Apache-2.0; retain license/notices and comply with applicable terms. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:e7e06d107c6c86ed0cf45445f1790720b5092149c4c95f4d965844e9afbfdc89",
    "textOnly": true,
    "licenseDigests": [
      "sha256:43070e2d4e532684de521b885f385d0841030efa2b1a20bafb76133a5e1379c1"
    ]
  },
  {
    "id": "deepseek-r1-1-5b",
    "tag": "deepseek-r1:1.5b",
    "name": "DeepSeek R1 1.5b",
    "family": "deepseek-r1",
    "description": "Small reasoning distill; outputs may spend substantial tokens thinking and can be unreliable on difficult work.",
    "categories": [
      "reasoning"
    ],
    "downloadBytes": 1117322768,
    "recommendedRamGb": 8,
    "license": "MIT",
    "licenseUrl": "https://ollama.com/library/deepseek-r1:1.5b/blobs/6e4c38e1172f",
    "sourceUrl": "https://ollama.com/library/deepseek-r1:1.5b",
    "notes": "Commercial use permitted under MIT; retain copyright/license notice. Distillation uses a Qwen base; keep applicable Apache2 base notices as well. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:e0979632db5a88d1a53884cb2a941772d10ff5d055aabaa6801c4e36f3a6c2d7",
    "textOnly": true,
    "licenseDigests": [
      "sha256:6e4c38e1172f42fdbff13edf9a7a017679fb82b0fde415a3e8b3c31c6ed4a4e4"
    ]
  },
  {
    "id": "deepseek-r1-8b-0528-qwen3-q4-k-m",
    "tag": "deepseek-r1:8b-0528-qwen3-q4_K_M",
    "name": "DeepSeek R1 8b-0528-qwen3-q4_K_M",
    "family": "deepseek-r1",
    "description": "Explicit Qwen3-based0528 distill avoids ambiguous8B default/base-license changes; MIT model with Apache2 base obligations.",
    "categories": [
      "reasoning",
      "coding"
    ],
    "downloadBytes": 5225376047,
    "recommendedRamGb": 24,
    "license": "MIT",
    "licenseUrl": "https://ollama.com/library/deepseek-r1:8b-0528-qwen3-q4_K_M/blobs/6e4c38e1172f",
    "sourceUrl": "https://ollama.com/library/deepseek-r1:8b-0528-qwen3-q4_K_M",
    "notes": "Commercial use permitted under MIT; retain copyright/license notice. Distillation uses a Qwen base; keep applicable Apache2 base notices as well. RAM guidance assumes one loaded model and 4K–8K context; not a speed or quality guarantee.",
    "manifestDigest": "sha256:6995872bfe4c521a67b32da386cd21d5c6e819b6e0d62f79f64ec83be99f5763",
    "textOnly": true,
    "licenseDigests": [
      "sha256:6e4c38e1172f42fdbff13edf9a7a017679fb82b0fde415a3e8b3c31c6ed4a4e4"
    ]
  }
];
export const localModelPacks: DesktopModelPack[] = [
  {
    "id": "small",
    "name": "Small",
    "description": "For lighter computers: a recent general model and a small coding specialist. About 2.9 GB to download; plan for 8 GB system RAM and one loaded model at a time.",
    "modelIds": [
      "qwen3-5-2b-q4-k-m",
      "qwen2-5-coder-1-5b"
    ]
  },
  {
    "id": "balanced",
    "name": "Balanced",
    "description": "For everyday project work: a general/coding model and a multilingual model whose model card includes Hebrew. About 5.8 GB; plan for 16 GB RAM and one loaded model at a time.",
    "modelIds": [
      "qwen3-5-4b-q4-k-m",
      "phi4-mini-3-8b-q4-k-m"
    ]
  },
  {
    "id": "powerful",
    "name": "Powerful",
    "description": "For larger computers: a stronger general model, dedicated coder and multilingual assistant. About 18 GB; plan for 24 GB RAM and one loaded model at a time. CPU responses may be slow.",
    "modelIds": [
      "qwen3-5-9b-q4-k-m",
      "qwen2-5-coder-14b",
      "phi4-mini-3-8b-q4-k-m"
    ]
  }
];
