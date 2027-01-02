# DARCODai — Harness Modular de Agentes de Programación con IA

Proyecto académico de la asignatura **Nuevos Paradigmas de Programación** (Universidad de Cuenca — Facultad de Ingeniería, Carrera de Ingeniería en Ciencias de la Computación).

DARCODai es un harness CLI modular, tipado en TypeScript estricto y ejecutable sobre Node.js 20+ (ESM), diseñado para orquestar LLMs dentro de fronteras deterministas con herramientas controladas, skills dinámicas, perfiles multi-agente, guardrails HITL y observabilidad en JSONL.

## Inicio rápido

Con Node.js 22.20 y npm 10, desde la raíz del proyecto:

```sh
npm ci
npm run dev -- --demo
npm run dev
```

La demostración usa un modelo simulado y no necesita credenciales. En la consola, prueba `/help`, `/doctor`, `/agent reviewer`, `/skills`, `/permissions` y `/exit`.

## Guías del producto

- [Arquitectura y flujo de ejecución](docs/architecture.md). Contexto, presupuesto compartido, historial y cancelación.
- [Agentes y permisos](docs/agents.md). El orquestador delega en `architect`, `coder` y `reviewer`. Los perfiles se configuran en JSON.
- [Skills](docs/skills.md). Ocho guías Markdown con carga bajo demanda y ejemplos de extensión.
- [Consola](docs/cli.md). Comandos, proveedores, configuración, pruebas y demostración.

La consola integra por defecto el `ToolRegistry` con `load_skill`, `delegate_to_agent`, herramientas de lectura (`read_file`, `list_directory`, `search_files`) y herramientas sensibles con aprobación humana `[y/n]` (`write_file`, `run_command` con timeout máximo de 30 s). Consulta `/tools` o `/doctor` para ver las capacidades activas del agente.

## Arquitectura por Capas

1. **CLI / Capa de Presentación (`src/cli/`)**: consola REPL interactiva, comandos slash y solicitudes de aprobación HITL.
2. **Orquestador y Gestor de Agentes (`src/agents/`, `agents/`)**: registro de perfiles declarativos en JSON y delegación de sub-tareas.
3. **Motor de Ejecución (`src/core/agent-loop.ts`)**: bucle agéntico determinista con límite inmutable de iteraciones (`maxIterations <= 10`).
4. **Gestor de Contexto (`src/core/context-manager.ts`)**: ensamblaje dinámico del System Prompt y compactación atómica por turno.
5. **Capa de Proveedores de Modelo (`src/models/`)**: adaptadores polimórficos con `NVIDIA NIM`, `OpenRouter` y `MockProvider` como proveedores principales (y soporte opcional para OpenAI, Ollama y Gemini).
6. **Observabilidad (`src/core/logger.ts`)**: registro estructurado de eventos por sesión en `logs/session-*.jsonl`.
7. **Herramientas y Guardrails (`src/tools/`)**: `ToolRegistry`, validación Zod, sandboxing de rutas contra path traversal y symlinks, escritura atómica, shell con timeout de 30 s y aprobación humana `[y/n]`.
8. **Skills Dinámicas (`src/skills/`, `skills/`)**: indexación lazy de habilidades en Markdown con frontmatter YAML.

## Requisitos e Instalación

- Node.js compatible con las dependencias del lockfile (se recomienda 22.20 o una versión compatible posterior)
- npm 10+

```bash
npm ci
npm run test
```

Para proveedores externos, copia [.env.example](.env.example) a `.env` y completa únicamente los valores necesarios. La CLI (`npm run dev`) carga `.env` automáticamente mediante `dotenv/config`.

Proveedores principales del proyecto (capa gratuita):

- `NVIDIA_API_KEY`, `NVIDIA_BASE_URL` y `NVIDIA_MODEL` (por defecto `nvidia/nemotron-3.5-super-vl-120b-a12b`)
- `OPENROUTER_API_KEY`, `OPENROUTER_BASE_URL` y `OPENROUTER_MODEL` (por defecto `openrouter/free`)

Proveedores opcionales:

- `OPENAI_API_KEY`, `OPENAI_MODEL` y `OPENAI_BASE_URL`
- `OLLAMA_BASE_URL` y `OLLAMA_MODEL`
- `GEMINI_API_KEY` y `GEMINI_MODEL`

## Proveedores de Modelos Soportados

La capa `src/models/` expone la fábrica unificada `createModelProvider(providerName, options)` compatible con los siguientes identificadores:

- `mock`: proveedor simulado offline para pruebas unitarias e integración sin costo.
- `nvidia` (alias `nvidia-nim`): API gratuita de prototipado en NVIDIA NIM compatible con OpenAI (por defecto `nvidia/nemotron-3.5-super-vl-120b-a12b`, también probado `nvidia/nemotron-3.5-lightning-30b-a3b`).
- `openrouter`: acceso a modelos `:free` mediante `openrouter/free` u otro slug con soporte de `tools` (ej. `nvidia/nemotron-3.5-super-vl:free` o `nvidia/nemotron-3-ultra-550b-a55b:free`).
- `openai`: API oficial de OpenAI (opcional).
- `ollama`: servidor local compatible con OpenAI sin API key (opcional).
- `gemini`: Google Gemini vía `@google/genai` (opcional).

## Scripts Disponibles

```bash
npm run build                    # Compila TypeScript estricto hacia dist/
npm run typecheck                # Verifica tipos sin emitir archivos
npm run test                     # Ejecuta la suite de pruebas con Vitest (sin internet ni API keys)
npm run test:watch               # Ejecuta Vitest en modo observador
npm run dev -- --demo            # Ejecuta la demostración guiada offline (19 comprobaciones)
npm run check:model -- mock      # Verifica la fábrica de modelos en modo offline
npm run check:model -- nvidia    # Prueba conectividad real y tool schema con NVIDIA NIM
npm run check:model -- openrouter # Prueba conectividad real y tool schema con OpenRouter
npm run dev                      # Ejecuta la CLI interactiva cargando .env
```

## Guion Rápido de Demostración y Defensa

1. **Verificación offline (sin red ni API keys):**
   ```bash
   npm run test
   npm run dev -- --demo
   ```
2. **Sesión interactiva real:**
   ```bash
   npm run dev
   ```
   - `/doctor`: confirmar `Registro central inyectado`, `Pendientes del registro —`, 4 perfiles, 8 skills y estado de claves (`nvidia`, `openrouter`).
   - `/tools`: verificar que `orchestrator`, `architect` y `reviewer` solo tienen lectura y `load_skill`, mientras `coder` suma `write_file` y `run_command`.
   - `/models`: listar los presets gratuitos verificados de NVIDIA NIM y OpenRouter (sin exponer claves).
   - `/model nemotron-super --all` (o `/model openrouter google/gemma-4-31b-it:free --all`): cambiar proveedor y modelo en toda la sesión, incluidos los sub-agentes delegados. Usa `/model default` para restaurar.
   - `load_skill`: pedir revisar un cambio según la guía `code-review`.
   - **HITL y seguridad**: cambiar a `/agent coder`, pedir crear un archivo o ejecutar `node -e "console.log('ok')"` y probar rechazar (`n`) y aprobar (`y`).
   - **Auditoría**: revisar el archivo generado en `logs/session-*.jsonl` (`prompt`, `model_request`, `model_response`, `tool_call`, `tool_result`, `approval`, `finish`).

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
