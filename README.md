# running-coach-ai
Running Coach AI
Running Coach AI es un servidor privado de Model Context Protocol (MCP) que conecta ChatGPT y Claude con Garmin Connect. Permite consultar los entrenamientos ya sincronizados con Garmin, comparar sesiones y analizar la evolución del volumen y el ritmo desde una conversación.

El servidor ofrece acceso de solo lectura al historial de running (exterior y cinta) y fuerza y a métricas como frecuencia cardíaca, sueño, variabilidad de la frecuencia cardíaca (HRV) y Body Battery, según los datos disponibles en Garmin. El asistente conectado puede usar ese contexto para analizar una carrera o proponer un plan de entrenamiento adaptado a un objetivo.

## Qué necesitas para usarlo
- Una cuenta de Garmin Connect con las actividades sincronizadas.
- Una cuenta de GitHub autorizada como propietaria de la instancia.
- El conector Running Coach AI en ChatGPT, si ya lo tienes y tu plan lo permite, o un conector remoto en Claude. Puedes tener ambos activos.
Una vez conectado, puedes pedirle a cualquiera de los dos «Compara mis dos últimas carreras y dime cómo han cambiado el ritmo y la frecuencia cardíaca» o «Usa mis últimas cuatro semanas de entrenamiento para proponerme dos sesiones semanales de cara a una media maratón».

Para consultar solo la cinta, pide «Analiza mi última sesión de cinta» o usa `get_running_activities` con `surface: "treadmill"`. Registra la sesión con el perfil **Cinta** de tu Garmin y sincronízala con Garmin Connect. Las sesiones de cinta cuentan en el volumen de running y las marcas de 5 y 10 km se calculan con las demás carreras.

## Conectar Claude

1. En [Claude](https://claude.ai/), abre **Personalizar → Conectores** y añade un conector personalizado llamado **Running Coach AI**.
2. Usa `https://running-coach-ai-blush.vercel.app/api/mcp` en la instancia oficial, o la URL HTTPS de tu propio MCP. Selecciona **OAuth → Registro automático (DCR)**. No elijas CIMD ni introduzcas credenciales manuales.
3. Inicia sesión con la misma cuenta de GitHub autorizada que usas en ChatGPT. En un chat nuevo, activa Running Coach AI y pide que ejecute `check_connection`.

No necesitas claves API de OpenAI o Anthropic ni volver a enlazar el reloj. Ambos clientes usan el mismo servidor y Garmin, con sesiones, renovaciones OAuth y límites de llamadas al MCP separados. El límite de peticiones a Garmin sigue siendo compartido. Si un asistente no está disponible, abre el otro y usa allí el conector. No se transfieren conversaciones ni se cambia automáticamente de asistente. Si falla el MCP, Redis o Garmin, cambiar de asistente no resuelve ese fallo compartido.

- [Conectores remotos de Claude](https://support.claude.com/es/articles/11175166-comienza-con-conectores-personalizados-usando-mcp-remoto).
- [Requisitos actuales de OpenAI para crear conexiones MCP](https://help.openai.com/es-es/articles/12584461-conectar-servidores-mcp-personalizados-en-chatgpt). Conserva tu conexión de ChatGPT si ya funciona: la disponibilidad para crear otra depende del plan y del espacio de trabajo.

## Qué necesitas para desplegar tu propia instancia
- Una clave personal de la API de Garmin Connect (GARMIN_API_KEY).
- Una aplicación OAuth de GitHub (GITHUB_CLIENT_ID y GITHUB_CLIENT_SECRET).
- Una instancia de Upstash Redis para gestionar las sesiones y limitar la frecuencia de peticiones (UPSTASH_REDIS_REST_URL y UPSTASH_REDIS_REST_TOKEN).
- Un proyecto en Vercel para alojar el servidor. Configura la URL del despliegue y el ID del usuario autorizado en lib/oauth.ts, registra /api/auth/callback como ruta de retorno en GitHub y conecta el endpoint /api/mcp desde los clientes que quieras usar.
