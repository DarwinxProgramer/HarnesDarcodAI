# Agentes y permisos

Los [perfiles](../agents/) combinan instrucciones, modelo, habilidades y límites. [AgentLoader](../src/agents/agent-loader.ts) valida con Zod el contrato `AgentConfig`, las referencias y los permisos. El motor solo ofrece herramientas efectivas.

| Perfil | Herramientas locales | Capacidades externas previstas |
|---|---|---|
| orchestrator | load_skill, delegate_to_agent | Lectura, listado y búsqueda |
| architect | load_skill | Lectura, listado y búsqueda |
| coder | load_skill | Lectura, listado, búsqueda, escritura y shell |
| reviewer | load_skill con referencia a code-review | Lectura, listado y búsqueda |

## Delegación y aislamiento (RF05)

```mermaid
sequenceDiagram
    participant P as Orquestador
    participant T as delegate_to_agent
    participant H as Agente destino
    P->>T: agentId y task
    T->>T: comprobar destino, ancestros y presupuesto
    T->>H: perfil y memoria independiente
    H-->>T: respuesta o error
    T-->>P: observación para el siguiente ciclo
```

Solo el orquestador puede delegar. Los hijos reciben la tarea explícita, su propio contexto y las aprobaciones de la sesión. La ejecución es secuencial, con un nivel y tres delegaciones por defecto. Se comprueban los ancestros y el [presupuesto compartido](architecture.md). Los perfiles de lectura no pueden delegar para obtener permisos indirectos.

## Política y registro

La [política de acceso](../agents/access.policy) es JSON administrativo. Se lee desde la instalación o desde una raíz de confianza indicada mediante `policyRoot`. Proteger el archivo y los perfiles frente a cambios no autorizados. El texto del modelo o de una guía no puede conceder permisos.

- `allowedTools` declara herramientas obligatorias. Una referencia externa obligatoria que falta impide cargar el perfil.
- `optional` añade capacidades previstas que pueden permanecer pendientes. [policy.ts](../src/agents/policy.ts) limita los nombres conocidos y el máximo autorizado por rol.
- `/permissions` compara declaraciones, capacidades previstas, conocidas, registradas, autorizadas y disponibles. Las operaciones sensibles requieren además `requiresApproval`. La vista de ejecución vuelve a comprobarlo al despachar.

La CLI incorpora las dos [herramientas de sistema](../src/tools/system.tools.ts). El registro central y sus cinco operaciones externas están pendientes. Para integrarlo, inyectar un `ToolRegistryContract` mediante `registry` al componer la sesión. El registro debe validar parámetros, contener rutas, solicitar aprobación para `write_file` y `run_command`, garantizar escritura segura y aplicar el límite de shell de 30 segundos. La marca de aprobación por sí sola no garantiza esas protecciones. Verificar también denegaciones sin efectos.

## Añadir un perfil de lectura (RNF02)

Crear `agents/analyst.json` con un identificador único. Ejemplo mínimo con una guía existente:

```json
{
  "id": "analyst",
  "name": "Analista",
  "description": "Examina requisitos y propone pruebas.",
  "modelProvider": "mock",
  "modelName": "default",
  "systemPrompt": "Identifica requisitos ambiguos y explica cómo verificarlos.",
  "allowedTools": ["load_skill"],
  "defaultSkills": ["testing-strategy"],
  "maxIterations": 4
}
```

Usar un entero de 1 a 10 para `maxIterations`. Ejecutar `/reload`, `/inspect agent analyst` y `/agent analyst`. Para permitir la delegación, autorizar por separado el identificador en `targets` de la política y recargar. Solo se anuncian destinos con un perfil presente. Consultar la [selección de proveedor](cli.md) antes de enviar datos.
