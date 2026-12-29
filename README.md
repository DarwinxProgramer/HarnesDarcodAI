# DARCODai — Harness Modular de Agentes de Programación con IA

Proyecto académico de la asignatura **Nuevos Paradigmas de Programación** (Universidad de Cuenca — Facultad de Ingeniería, Carrera de Ingeniería en Ciencias de la Computación).

DARCODai es un harness CLI modular, tipado en TypeScript estricto y ejecutable sobre Node.js 20+ (ESM), diseñado para orquestar LLMs dentro de fronteras deterministas con herramientas controladas, skills dinámicas, perfiles multi-agente, guardrails HITL y observabilidad en JSONL.

## Arquitectura por Capas

1. **CLI / Capa de Presentación (`src/cli/`)**: consola REPL interactiva, comandos slash y solicitudes de aprobación HITL.
2. **Orquestador y Gestor de Agentes (`src/agents/`, `agents/`)**: registro de perfiles declarativos en JSON y delegación de sub-tareas.
3. **Motor de Ejecución (`src/core/agent-loop.ts`)**: bucle agéntico determinista con límite inmutable de iteraciones (`maxIterations <= 10`).
4. **Gestor de Contexto (`src/core/context-manager.ts`)**: ensamblaje dinámico del System Prompt y compactación atómica por turno.
5. **Capa de Proveedores de Modelo (`src/models/`)**: adaptadores polimórficos para Gemini, OpenAI, Ollama y `MockProvider`.
6. **Observabilidad (`src/core/logger.ts`)**: registro estructurado de eventos por sesión en `logs/session-*.jsonl`.
7. **Herramientas y Guardrails (`src/tools/`)**: validación Zod, sandboxing de rutas y ejecución aprobada por el usuario.
8. **Skills Dinámicas (`src/skills/`, `skills/`)**: indexación lazy de habilidades en Markdown con frontmatter YAML.

## Requisitos e Instalación

- Node.js v20+ LTS
- npm 10+

```bash
npm install
cp .env.example .env
```

Completa las variables necesarias en `.env` (nunca se sube al repositorio):

- `GEMINI_API_KEY` y `GEMINI_MODEL`
- `NVIDIA_API_KEY`, `NVIDIA_BASE_URL` y `NVIDIA_MODEL`
- `OPENROUTER_API_KEY`, `OPENROUTER_BASE_URL` y `OPENROUTER_MODEL`
- `OPENAI_API_KEY`, `OPENAI_MODEL` y `OPENAI_BASE_URL`
- `OLLAMA_BASE_URL` y `OLLAMA_MODEL`

## Proveedores de Modelos Soportados

La capa `src/models/` expone la fábrica unificada `createModelProvider(providerName, options)` compatible con los siguientes identificadores:

- `mock`: proveedor simulado offline para pruebas unitarias e integración sin costo.
- `gemini`: Google Gemini vía `@google/genai` (Free Tier o Paid Tier con créditos mensuales).
- `nvidia` (alias `nvidia-nim`): API gratuita de prototipado en NVIDIA NIM compatible con OpenAI (ej. `deepseek-ai/deepseek-v4.1-flash` o `nvidia/nemotron-3-ultra-550b-a55b`).
- `openrouter`: acceso a modelos `:free` mediante `openrouter/free` u otro slug configurado.
- `openai`: API oficial de OpenAI.
- `ollama`: servidor local compatible con OpenAI sin API key.

## Scripts Disponibles

```bash
npm run build                    # Compila TypeScript estricto hacia dist/
npm run typecheck                # Verifica tipos sin emitir archivos
npm run test                     # Ejecuta la suite de pruebas con Vitest (sin internet ni API keys)
npm run test:watch               # Ejecuta Vitest en modo observador
npm run check:model -- mock      # Verifica la fábrica de modelos en modo offline
npm run check:model -- nvidia    # Prueba conectividad real y tool schema con NVIDIA NIM
npm run check:model -- gemini    # Prueba conectividad real y tool schema con Gemini
npm run check:model -- openrouter # Prueba conectividad real y tool schema con OpenRouter
npm run dev                      # Ejecuta la CLI mediante tsx
```

## Distribución del Equipo y Ramas Git

Se utiliza Git Flow ligero: `main` (estable), `dev` (integración) y ramas `feat/*` por módulo.

| Integrante | Responsabilidad | Rama |
|---|---|---|
| Darwin Chuqui | Arquitectura Core, Agent Loop, Context Manager e Integración | `feat/core-loop` |
| Christopher Timbi | Capa de Proveedores de Modelos y Observabilidad (Logger JSONL) | `feat/models` |
| Jhustyn Carvajal | Sistema de Herramientas y Guardrails | `feat/tools` |
| Andrés Menes | Sistema de Skills, Multi-Agente e Interfaz CLI | `feat/skills-agents` |

## Regla de Congelación de Contratos

El archivo `src/core/types.ts` es la fuente única de verdad de las interfaces compartidas entre todos los módulos. Ninguna rama debe modificar o renombrar sus firmas sin acuerdo previo del equipo y Pull Request revisado hacia `dev`.
