# Arquitectura de ejecución

DARCODai separa las decisiones del modelo de las operaciones que el proceso permite. Los contratos compartidos se definen en [types.ts](../src/core/types.ts). La composición comienza en [main](../src/cli/index.ts), que abre la sesión, prepara el registro JSONL y conecta la terminal o la demostración.

```mermaid
flowchart TD
  CLI[main y session] --> O[Orchestrator]
  CLI --> D[Diagnóstico y trazas]
  O --> A[AgentLoader y política]
  A --> S[SkillLoader]
  O --> B[runAgentLoop]
  B --> C[ContextManager]
  B --> M[ModelProvider]
  B --> T[scopedTools]
  T --> S
  T -->|delegación| O
  T -. inyección .-> R[ToolRegistryContract externo]
  D --> L[JsonlExecutionLogger]
  B --> L
```

## De la entrada a la respuesta

1. [session](../src/cli/commands.ts) interpreta las órdenes locales. Un mensaje normal abre un turno con memoria provisional del agente activo.
2. [Orchestrator](../src/agents/orchestrator.ts) resuelve perfil, política, proveedor y herramientas efectivas. El mensaje de sistema combina instrucciones, referencias a guías, catálogo resumido y reglas.
3. [runAgentLoop](../src/core/agent-loop.ts) compacta el contexto y entrega al proveedor los mensajes y definiciones permitidas. Ante llamadas, registra el mensaje del asistente, comprueba permisos y añade una observación por operación.
4. El bucle vuelve a consultar el modelo hasta obtener texto final o una condición de parada. El orquestador conserva el resultado estructurado de la ejecución. La sesión decide qué historial confirmar.

## Memoria y límites

Para RF06, [ContextManager](../src/core/context-manager.ts) estima por mensaje un token por cada cuatro caracteres redondeando hacia arriba, más cuatro tokens de estructura. Incluye llamadas e identificadores. El límite inicial es de 8000 tokens estimados y se configura con `maxTokens`. Al podar conserva el sistema, el turno más reciente y los bloques de llamadas con sus resultados.

Si el bloque protegido aún excede el límite, el adaptador impide enviar la solicitud. La consola confirma la memoria provisional solo si `stopReason` es `completed`, el turno no se canceló y cabe en la ventana. Un fallo de herramienta puede quedar como observación cuando el modelo se recupera y finaliza. Un error de proveedor o el agotamiento del bucle conserva la conversación previamente confirmada. El núcleo llamado directamente puede conservar un bloque excesivo.

Cada turno admite hasta diez intentos efectivos de inferencia entre el agente principal y todos sus hijos (RNF04). Un fallo del proveedor consume un intento. Los comandos locales y las acciones de herramientas no consumen inferencias. El perfil también limita sus propias iteraciones y se rechazan respuestas con más de 32 llamadas. Si un hijo consume el último intento, el padre puede quedarse sin margen para consolidar.

## Cancelación y observabilidad

La señal de cancelación se comprueba antes de inferir, después de recibir una respuesta y antes de despachar herramientas. La consola espera a que termine una solicitud pendiente y descarta las respuestas tardías. El contrato actual del proveedor no permite detener el transporte ni garantizar que cese el consumo. Descartar un turno tampoco revierte acciones externas.

[ExecutionLogger](../src/core/logger.ts) registra eventos en `logs/session-*.jsonl`. Las ejecuciones se relacionan por `runId` y `parent`. La consola filtra textos de usuario, argumentos y errores crudos. `history_discarded` identifica turnos descartados y `external_effect_possible` señala intentos de operaciones sensibles, sin certificar que tuvieron efecto. Los contadores corresponden a eventos y pueden incluir varios errores de una misma tarea. Las estimaciones locales se distinguen de las métricas opcionales de los proveedores.

Véanse [agentes](agents.md), [skills](skills.md) y [uso de la consola](cli.md).
