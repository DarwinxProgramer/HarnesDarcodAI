export interface ModelPreset {
  id: string;
  provider: 'nvidia' | 'openrouter';
  model: string;
  label: string;
  supportsTools: boolean;
  note: string;
}

export const FREE_MODEL_PRESETS: readonly ModelPreset[] = [
  {
    id: 'nemotron-super',
    provider: 'nvidia',
    model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    label: 'Nemotron 3.5 Super VL 120B (NVIDIA NIM)',
    supportsTools: true,
    note: 'Default verified model for DARCODai tool calling',
  },
  {
    id: 'nemotron-lightning',
    provider: 'nvidia',
    model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    label: 'Nemotron 3.5 Lightning 30B (NVIDIA NIM)',
    supportsTools: true,
    note: 'Lighter Nemotron 3.5 variant',
  },
  {
    id: 'nemotron-ultra',
    provider: 'openrouter',
    model: 'nvidia/nemotron-3-ultra-550b-a55b:free',
    label: 'Nemotron 3 Ultra 550B :free (OpenRouter)',
    supportsTools: true,
    note: 'Large reasoning model via OpenRouter free tier',
  },
  {
    id: 'openrouter-nemotron',
    provider: 'openrouter',
    model: 'nvidia/nemotron-3.5-super-vl:free',
    label: 'Nemotron 3.5 Super VL :free (OpenRouter)',
    supportsTools: true,
    note: 'OpenRouter free mirror with tool calling',
  },
  {
    id: 'gemma-31b',
    provider: 'openrouter',
    model: 'google/gemma-4-31b-it:free',
    label: 'Gemma 4 31B :free (OpenRouter)',
    supportsTools: true,
    note: 'Free tool-capable alternative via OpenRouter',
  },
  {
    id: 'gemma-26b',
    provider: 'openrouter',
    model: 'google/gemma-4-26b-a4b-it:free',
    label: 'Gemma 4 26B :free (OpenRouter)',
    supportsTools: true,
    note: 'Compact free tool-capable alternative',
  },
  {
    id: 'glm-free',
    provider: 'openrouter',
    model: 'z-ai/glm-5.3:free',
    label: 'GLM 5.3 :free (OpenRouter)',
    supportsTools: true,
    note: 'Free coding-capable model via OpenRouter',
  },
  {
    id: 'openrouter-auto',
    provider: 'openrouter',
    model: 'openrouter/free',
    label: 'OpenRouter Free Auto-Router',
    supportsTools: true,
    note: 'Auto-routes to an available free model',
  },
];

export function findModelPreset(idOrAlias: string): ModelPreset | undefined {
  const normalized = idOrAlias.trim().toLowerCase();
  return FREE_MODEL_PRESETS.find((preset) => preset.id.toLowerCase() === normalized);
}

function getKeyStatus(provider: ModelPreset['provider'], env: NodeJS.ProcessEnv): string {
  const envVar = provider === 'nvidia' ? 'NVIDIA_API_KEY' : 'OPENROUTER_API_KEY';
  return env[envVar]?.trim() ? 'configurado' : 'sin clave';
}

export function formatModelCatalog(env: NodeJS.ProcessEnv = process.env): string {
  const lines: string[] = ['Modelos gratuitos disponibles:'];

  for (const preset of FREE_MODEL_PRESETS) {
    const status = getKeyStatus(preset.provider, env);
    lines.push(`- ${preset.id} · ${preset.provider} (${status}) · ${preset.model}`);
  }

  lines.push('');
  lines.push('Uso:');
  lines.push('  /model nemotron-super --all');
  lines.push('  /model openrouter google/gemma-4-31b-it:free --all');
  lines.push('  /model default');

  return lines.join('\n');
}
