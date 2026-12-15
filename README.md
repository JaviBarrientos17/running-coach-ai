# running-coach-ai
Running Coach AI
Running Coach AI es un servidor privado de Model Context Protocol (MCP) que conecta ChatGPT con Garmin Connect. Permite consultar los entrenamientos ya sincronizados con Garmin, comparar sesiones y analizar la evolución del volumen y el ritmo desde una conversación.

El servidor ofrece acceso de solo lectura al historial de running (exterior y cinta) y fuerza y a métricas como frecuencia cardíaca, sueño, variabilidad de la frecuencia cardíaca (HRV) y Body Battery, según los datos disponibles en Garmin. ChatGPT puede usar ese contexto para analizar una carrera o proponer un plan de entrenamiento adaptado a un objetivo.

Qué necesitas para usarlo
- Una cuenta de Garmin Connect con las actividades sincronizadas.
- Acceso al conector Running Coach AI en ChatGPT e iniciar sesión con la cuenta de GitHub autorizada. La instancia actual está configurada para un único propietario.
Una vez conectado, puedes pedirle a ChatGPT «Compara mis dos últimas carreras y dime cómo han cambiado el ritmo y la frecuencia cardíaca» o «Usa mis últimas cuatro semanas de entrenamiento para proponerme dos sesiones semanales de cara a una media maratón».

Para consultar solo la cinta, pide «Analiza mi última sesión de cinta» o usa `get_running_activities` con `surface: "treadmill"`. Registra la sesión con el perfil **Cinta** de tu Garmin y sincronízala con Garmin Connect. Las sesiones de cinta cuentan en el volumen de running y las marcas de 5 y 10 km se calculan con las demás carreras.

Qué necesitas para desplegar tu propia instancia
- Una clave personal de la API de Garmin Connect (GARMIN_API_KEY).
- Una aplicación OAuth de GitHub (GITHUB_CLIENT_ID y GITHUB_CLIENT_SECRET).
- Una instancia de Upstash Redis para gestionar las sesiones y limitar la frecuencia de peticiones (UPSTASH_REDIS_REST_URL y UPSTASH_REDIS_REST_TOKEN).
- Un proyecto en Vercel para alojar el servidor. Configura la URL del despliegue y el ID del usuario autorizado en lib/oauth.ts, registra /api/auth/callback como ruta de retorno en GitHub y conecta el endpoint /api/mcp desde ChatGPT.
