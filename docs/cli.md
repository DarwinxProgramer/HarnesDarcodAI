# Consola interactiva

Desde la raíz del proyecto, con una versión compatible de Node.js y npm, ejecutar:

```sh
npm ci
npm run dev -- --demo
npm run dev
```

La instalación necesita acceso al registro o una caché suficiente. La demostración y las pruebas funcionan sin claves ni conexiones a modelos. En PowerShell se puede usar `npm.cmd`. Para ejecutar el código compilado, usar `npm run build` y después `node dist/cli/index.js`.

## Primer recorrido

La sesión inicial usa `orchestrator` y `mock`. El simulador interactivo devuelve respuestas genéricas. Para observar llamadas programadas, ejecutar la demostración. Este recorrido inspecciona los permisos reales del proceso sin enviar solicitudes externas:

```text
/doctor
/agents
/agent reviewer
/permissions
/inspect skill code-review
/skill code-review
/session
/exit
```

## Comandos (RF08)

| Orden | Efecto |
|---|---|
| `/help`, `/version`, `/status` | Ayuda, versión y configuración activa |
| `/doctor` | Diagnóstico local de perfiles, guías, adaptadores y registro sin probar credenciales ni conectividad |
| `/agents`, `/agent <id>` | Listar o seleccionar perfil |
| `/inspect agent <id>` | Mostrar configuración declarada y capacidades |
| `/tools`, `/permissions` | Ver herramientas disponibles o comparar permisos y pendientes |
| `/skills`, `/skill <nombre>`, `/inspect skill <nombre>` | Consultar catálogo, contenido o metadatos |
| `/model <proveedor>`, `/model default` | Elegir proveedor o restaurar el predeterminado |
| `/history`, `/clear` | Mostrar entradas confirmadas del usuario o limpiar memoria |
| `/context`, `/compact` | Consultar estimación o aplicar poda si se supera el límite |
| `/reload` | Recargar perfiles, política y guías |
| `/usage`, `/stats`, `/session` | Datos de consumo reportados, métricas operativas y estado de la sesión |
| `/trace` | Mostrar hasta 200 eventos recientes |
| `/cancel`, `/exit` | Solicitar cancelación local o cerrar la sesión |

En reposo, Ctrl+C o EOF cierran la consola. Durante una ejecución, Ctrl+C o `/cancel` solicitan cancelación cooperativa. Una solicitud en curso puede tardar en terminar. Consultar [historial y cancelación](architecture.md). Las aprobaciones requieren una terminal interactiva y una respuesta explícita `y`. La variable `NO_COLOR` desactiva los colores. La salida por tubería conserva campos estructurados para automatización.

## Selección de modelo

La CLI lee las variables del proceso. Consultar [.env.example](../.env.example). Para cargar un archivo local tras compilar se puede usar `node --env-file=.env dist/cli/index.js`. No guardar credenciales en el repositorio.

Cada perfil indica `modelProvider` y `modelName`. El valor `default` del modelo usa la configuración del adaptador. La consola admite `mock`, `gemini`, `openai`, `ollama`, `nvidia` y `openrouter`.

- La selección manual afecta al agente principal. Si coincide con su proveedor se conserva el modelo del perfil. Al cambiar de proveedor se usa el modelo predeterminado del adaptador. Los hijos usan sus perfiles.
- `/model mock` fuerza el simulador para toda la cadena y persiste al cambiar de agente. Las demás selecciones manuales se limpian al cambiar de agente. La fábrica de producción mantiene aislado al principal configurado por defecto como mock. Una fábrica inyectada es de confianza.
- `/model default` restaura la configuración del perfil, que podría usar un servicio de pago. Los cambios de modelo y de agente vacían el historial.

## Pruebas y demostración

Ejecutar `npm run typecheck`, `npm run build` y `npm run test`. Para acotar la ejecución, por ejemplo, usar `npm run test -- tests/agent-policy.test.ts`. Las pruebas con registros inyectados comprueban permisos y propagación de aprobaciones sin tocar archivos de usuario ni ejecutar shell.

La [demostración](../src/cli/demo.ts) también se ejecuta con `node dist/cli/index.js --demo`. Usa el proveedor simulado con el bucle, catálogo, delegación, permisos y registro reales. Comprueba la respuesta del hijo, denegaciones de escritura y shell, ciclos, presupuesto y recuperación de errores. Una desviación produce una salida de error. La demostración no mide la calidad de un modelo externo ni comprueba efectos de herramientas pendientes.
