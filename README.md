# Mercadito Backend

API REST para Mercadito: un marketplace para publicar productos, gestionar carritos, crear órdenes y dejar reseñas. Construido con **Express 5 + TypeScript + Prisma + PostgreSQL**, con notificaciones en tiempo real vía **Socket.IO** y colas de trabajo con **Redis + BullMQ**.

---

## Índice

1. [Requisitos previos](#1-requisitos-previos)
2. [Configuración del entorno](#2-configuración-del-entorno)
3. [Levantar la infraestructura (Docker)](#3-levantar-la-infraestructura-docker)
4. [Instalar dependencias](#4-instalar-dependencias)
5. [Aplicar migraciones de base de datos](#5-aplicar-migraciones-de-base-de-datos)
6. [Iniciar el servidor](#6-iniciar-el-servidor)
7. [Verificar que todo funciona](#7-verificar-que-todo-funciona)
8. [Scripts disponibles](#8-scripts-disponibles)
9. [Variables de entorno](#9-variables-de-entorno)
10. [Referencia de la API](#10-referencia-de-la-api)
11. [Autenticación y roles](#11-autenticación-y-roles)
12. [Socket.IO — Tiempo real](#12-socketio--tiempo-real)
13. [Email](#13-email)
14. [Estructura del proyecto](#14-estructura-del-proyecto)

---

## 1. Requisitos previos

| Herramienta | Versión mínima |
|---|---|
| Node.js | 18+ |
| npm | 9+ |
| Docker Desktop | cualquier versión reciente |
| Git | cualquier versión reciente |

---

## 2. Configuración del entorno

Copia la plantilla de variables de entorno y edítala con tus valores:

```bash
cp .env.example .env
```

Abre `.env` y rellena al menos las variables marcadas como obligatorias (ver [sección 9](#9-variables-de-entorno)).

> **Importante:** nunca subas tu archivo `.env` al repositorio. El `.gitignore` ya lo excluye.

---

## 3. Levantar la infraestructura (Docker)

El proyecto necesita **PostgreSQL** y **Redis** corriendo antes de iniciar el servidor. El `docker-compose.yaml` los provee:

```bash
docker compose up -d
```

Esto levanta dos contenedores en segundo plano:

| Contenedor | Puerto por defecto |
|---|---|
| `postgres-db-mercadito` | `5433` (configurable con `PGPORT`) |
| `redis-mercadito` | `6379` (configurable con `REDIS_PORT`) |

Para verificar que ambos están activos:

```bash
docker ps
```

Para detener los contenedores sin borrar los datos:

```bash
docker compose stop
```

Para detenerlos y borrar volúmenes (base de datos + caché Redis):

```bash
docker compose down -v
```

### Infraestructura para los tests e2e

`docker-compose.e2e.yaml` levanta una base de datos y un Redis **desechables** (contenedores `mercadito-e2e-*`, puertos `5434` y `6380`, sin volúmenes) para los tests Playwright del frontend. Es independiente del `docker-compose.yaml` de desarrollo, así que no toca tus datos ni choca con otros servicios. Normalmente no se usa a mano: lo gestiona `npm run e2e` en `Mercadito_Frontend` (ver su README).

---

## 4. Instalar dependencias

```bash
npm install
```

---

## 5. Aplicar migraciones de base de datos

Este paso crea todas las tablas y aplica los cambios de esquema. Solo necesitas hacerlo la primera vez, o cuando el esquema de Prisma cambie:

```bash
npx prisma migrate dev
```

Si quieres ver y editar los datos directamente con una interfaz visual:

```bash
npx prisma studio
```

---

## 6. Iniciar el servidor

### Modo desarrollo (con hot-reload)

```bash
npm run start:dev
```

El servidor arranca en `http://localhost:3000` (o el `PORT` que hayas definido en `.env`).

### Modo producción

```bash
npm run build
node dist/main.js
```

---

## 7. Verificar que todo funciona

```bash
curl http://localhost:3000/health
# → "OK"
```

También puedes importar la colección de Postman incluida en la raíz del proyecto: `Mercadito.postman_collection.json`.

### Ejecutar los tests

```bash
npm test
```

Para modo watch (re-ejecuta al guardar):

```bash
npm run test:watch
```

Para reporte de cobertura:

```bash
npm run test:coverage
```

---

## 8. Scripts disponibles

| Comando | Descripción |
|---|---|
| `npm run start:dev` | Servidor en desarrollo con nodemon |
| `npm run build` | Compila TypeScript → `dist/` |
| `npm test` | Ejecuta todos los tests una vez |
| `npm run test:watch` | Tests en modo watch |
| `npm run test:coverage` | Tests + reporte de cobertura |
| `npm run embeddings:backfill` | Encola el indexado de los productos sin embedding o desactualizados e imprime cuántos |
| `npm run eval:search` | Evalúa la recuperación con la API real de Voyage (cuesta centavos; requiere `VOYAGE_API_KEY`) |
| `npm run eval:assistant` | Evalúa el asistente de compras con el modelo real de OpenAI (unos 30 casos, cuesta centavos; requiere `OPENAI_API_KEY`) |
| `npm run docs:export` | Regenera `Mercadito.postman_collection.json` desde la spec OpenAPI |
| `npx prisma migrate dev` | Crea y aplica una nueva migración |
| `npx prisma studio` | Interfaz visual de la base de datos |
| `npx prisma generate` | Regenera el cliente de Prisma |

---

## 9. Variables de entorno

Todas las variables disponibles están en `.env.example`. A continuación se describen las más importantes:

### Base de datos

| Variable | Descripción | Ejemplo |
|---|---|---|
| `POSTGRES_USER` | Usuario de PostgreSQL | `mercadito_user` |
| `POSTGRES_PASSWORD` | Contraseña de PostgreSQL | `mi_password_seguro` |
| `POSTGRES_DB` | Nombre de la base de datos | `mercaditoDB` |
| `PGHOST` | Host de PostgreSQL | `localhost` |
| `PGPORT` | Puerto de PostgreSQL | `5433` |
| `DATABASE_URL` | URL de conexión completa para Prisma | *(construida con las vars de arriba)* |

### Aplicación

| Variable | Obligatoria en prod | Descripción |
|---|---|---|
| `PORT` | No | Puerto del servidor (default: `3000`) |
| `JWT_SECRET` | **Sí** | Secreto para firmar los JWT. Usar un valor aleatorio fuerte. |
| `ACCESS_TOKEN_TTL` | No | Vida del access token, formato `jsonwebtoken` (default: `15m`) |
| `REFRESH_TOKEN_TTL_SECONDS` | No | Vida de la sesión / refresh token en segundos (default: `604800`, 7 días) |
| `PASSWORD_MAX_ATTEMPTS` | No | Intentos con contraseña actual incorrecta antes de un `429` por usuario (default: `5`) |
| `PASSWORD_ATTEMPT_WINDOW_SECONDS` | No | Cuánto dura el bloqueo y el contador (default: `900`) |
| `EMAIL_CHANGE_TTL_MINUTES` | No | Vigencia del enlace de cambio de correo (default: `60`) |
| `CONTACT_EMAIL` | No | Correo del equipo que recibe el formulario de `/ayuda` (default: `soporte@mercadito.app`) |
| `CONTACT_RATE_LIMIT_PER_HOUR` | No | Mensajes de contacto por IP y hora (default: `5`) |
| `SALTS` | No | Rounds de bcrypt (default: `10`, rango válido: 1–31) |
| `APP_URL` | No | URL base del frontend para links de reset (dev: `http://localhost:4200`) |
| `CORS_ORIGIN` | No | Origen permitido para CORS. Ej: `http://localhost:4200`. Usar `*` solo en dev. |
| `ENABLE_DOCS` | No | Sirve Swagger UI en `/docs` y la spec en `/docs.json` (default: `true`, salvo en producción) |
| `LOW_STOCK_THRESHOLD` | No | Stock a partir del cual una venta dispara `stock:low` al vendedor (default: `5`; entero ≥ 0) |

### Redis

| Variable | Descripción |
|---|---|
| `REDIS_HOST` | Host de Redis (default: `localhost`) |
| `REDIS_PORT` | Puerto de Redis (default: `6379`) |

> Si el backend corre en tu máquina y Redis en Docker: `REDIS_HOST=localhost`.  
> Si ambos corren dentro de Docker en la misma red: `REDIS_HOST=redis`.

### Búsqueda semántica (Voyage + pgvector)

| Variable | Default | Descripción |
|---|---|---|
| `VOYAGE_API_KEY` | *(vacío)* | Sin key no se indexa (se registra un aviso) y la búsqueda responde en modo `text` |
| `VOYAGE_MODEL` | `voyage-3.5-lite` | Modelo de embeddings (vectores de 1024 dimensiones) |
| `EMBEDDINGS_PROVIDER` | `voyage` | `fake` es determinista, solo para tests y el arranque falla si `NODE_ENV` no es `test` |
| `SEARCH_MIN_SIMILARITY` | `0.47` | Similitud coseno mínima para que un candidato vectorial entre al ranking |
| `SEARCH_RATE_LIMIT_PER_MIN` | `30` | Búsquedas por usuario y minuto (`429` con `Retry-After` al superarlo) |
| `SEARCH_RATE_LIMIT_PER_MIN_IP` | `10` | Búsquedas por IP y minuto para visitantes sin sesión |
| `TRUST_PROXY` | *(vacío)* | Saltos de proxy de confianza (`1` detrás de Nginx) para que el límite por IP use la IP del visitante |
| `GLOBAL_RATE_LIMIT_PER_MIN` | `300` | Requests per IP and minute on every route except `/health` (429 with `Retry-After`) |
| `AUTH_RATE_LIMIT_PER_MIN` | `30` | Requests per IP and minute on `/auth/*` (login, register, reset, refresh) |
| `LOGIN_MAX_ATTEMPTS` | `10` | Failed logins per email before it is locked (429) |
| `LOGIN_LOCK_SECONDS` | `900` | How long a locked email waits; the counter also expires after this time |
| `ASSISTANT_ENABLED` | `true` | `false`, `0` or `off` switches the assistant off without removing the key (restart the process) |
| `ASSISTANT_DAILY_TOKENS_PER_USER` | `50000` | Tokens one user may spend per UTC day; `0` = no limit |
| `ASSISTANT_DAILY_TOKENS_TOTAL` | `1000000` | Tokens all users together may spend per UTC day; `0` = no limit |

- Postgres usa la imagen `pgvector/pgvector:pg17`; la migración `add_product_embeddings` crea la extensión `vector`. Haz un respaldo de `./database` antes del primer arranque con la imagen nueva.
- Crear o editar un producto encola su indexado en la cola BullMQ `embeddings` (un trabajo por producto, 5 intentos con backoff exponencial); guardar nunca espera a Voyage. Un producto nuevo aparece al instante por texto y por vectores unos segundos después.
- Para indexar el catálogo existente: `npm run embeddings:backfill` (con el servidor corriendo, para que el worker procese la cola).
- **Costo:** cada búsqueda con Voyage activo es una llamada de embedding, y el backfill consume tokens por producto. El límite por usuario contiene el abuso, pero no hay un tope global de gasto.

### Asistente de compras (OpenAI)

| Variable | Default | Descripción |
|---|---|---|
| `OPENAI_API_KEY` | *(vacío)* | Sin key el asistente queda **desactivado**: `GET /assistant/status` responde `enabled: false` y `POST /assistant/messages` responde `503`. El resto de la app no se ve afectada |
| `OPENAI_MODEL` | `gpt-6-luna` | Modelo del asistente (Responses API con function calling, `store: false`) |
| `LLM_PROVIDER` | `openai` | `fake` es un modelo con guion para los e2e; el arranque falla si `NODE_ENV` no es `test` |
| `ASSISTANT_RATE_LIMIT_PER_MIN` | `10` | Mensajes por usuario y minuto (`429` con `Retry-After` al superarlo) |
| `ASSISTANT_TIMEOUT_MS` | `30000` | Tiempo máximo de una llamada a OpenAI; al pasarlo la respuesta es `503` |

**Cómo funciona**

- El modelo usa herramientas sobre la API de Mercadito, siempre como el usuario de la sesión. Las de **lectura** se ejecutan al instante: `search_products` (la búsqueda híbrida), `get_product`, `view_cart`, `list_my_orders`, `get_order`.
- Las que **cambian datos** (`add_to_cart`, `update_cart_item`, `remove_cart_item`, `checkout`) solo **proponen**: se valida el estado actual y la propuesta queda en Redis 10 minutos. El modelo no tiene ninguna herramienta para confirmar.
- La acción se ejecuta únicamente con `POST /assistant/actions/:id/confirm` (una sola vez; repetirlo da `409`). `POST /assistant/actions/:id/reject` la descarta. Al confirmar se revalida todo: stock, que el ítem siga en el carrito y, en un pedido, que el carrito sea el mismo que vio el usuario (si cambió, `409` y no se crea ningún pedido).
- La conversación vive en Redis 24 horas (se renueva con cada mensaje); al modelo solo se le envían los últimos 20 mensajes y, en el siguiente turno, el resultado de confirmar o rechazar. Máximo 5 llamadas a herramientas por turno y 1000 caracteres por mensaje.
- Solo responde sobre compras en Mercadito, en español.

**Costo y privacidad**

- Cada mensaje es al menos una llamada a OpenAI (más una por herramienta usada). `gpt-6-luna` cuesta $0.10 / $0.50 por millón de tokens (entrada / salida). El límite por usuario y por turno contiene el abuso, pero no hay un tope global de gasto.
- Los mensajes, el carrito y los pedidos del usuario se envían a OpenAI; con la voz, también la grabación y el texto de las respuestas.

**Voz (SPEC 24)**

La voz es otra forma de entrar y salir del mismo asistente: el audio se transcribe a texto, el cliente lo envía por `POST /assistant/messages` y la respuesta puede leerse en voz alta. **Ninguna ruta de voz confirma acciones**: solo `POST /assistant/actions/:id/confirm`.

| Variable | Default | Descripción |
|---|---|---|
| `VOICE_ENABLED` | `true` | Interruptor general de la voz. Con `false` (o sin `OPENAI_API_KEY`, o con el asistente desactivado) `GET /assistant/status` devuelve `voice: { stt: false, tts: false }` y las rutas de voz responden `503` |
| `OPENAI_STT_MODEL` | `gpt-4o-mini-transcribe` | Modelo de transcripción (se pide en español) |
| `OPENAI_TTS_MODEL` | `gpt-4o-mini-tts` | Modelo de síntesis (MP3) |
| `OPENAI_TTS_VOICE` | `coral` | Voz con la que se lee |
| `VOICE_MAX_AUDIO_BYTES` | `1048576` | Tamaño máximo del audio (1 MB); más grande: `413` |
| `VOICE_MAX_AUDIO_SECONDS` | `30` | Duración máxima; más larga: `400` (1 s de tolerancia) |
| `VOICE_RATE_LIMIT_PER_MIN` | `10` | Dictados y, aparte, síntesis por usuario y minuto (`429` con `Retry-After`). No gastan el cupo de mensajes |
| `VOICE_DAILY_STT_SECONDS` | `600` | Tope diario (UTC) por usuario de audio transcrito. `0` = sin tope |
| `VOICE_DAILY_TTS_CHARS` | `20000` | Tope diario (UTC) por usuario de caracteres sintetizados. `0` = sin tope |

- `POST /assistant/voice/transcribe`: el cuerpo es el audio (`audio/webm`, `audio/ogg`, `audio/mp4` o `audio/wav`), leído con `express.raw` en memoria; se valida tipo, tamaño y duración (la que manda el navegador en `X-Audio-Duration`, la real en un WAV; si no se conoce se cobra como el máximo). Responde `{ data: { text } }`, con `text` vacío si no se entendió nada.
- `POST /assistant/voice/speak`: `{ text, pendingActions? }` (máx. 1500 caracteres). Quita Markdown, enlaces y emojis, recorta en el último fin de oración y, con `pendingActions: true`, termina siempre con la frase fija "Revisa y confirma en pantalla" (la pone el servidor, no el modelo). Responde `audio/mpeg`.
- **Privacidad:** el audio vive en memoria durante la petición; no se guarda en disco, Redis ni base de datos, y los registros no contienen audio ni transcripciones (un fallo del proveedor solo registra su código).
- **Pruebas:** con `LLM_PROVIDER=fake` (solo `NODE_ENV=test`) la voz usa un proveedor falso: un audio cuyo contenido empieza por `fake:` se transcribe al resto del texto, cualquier otro a "busca tomate", y la síntesis devuelve silencio.
- **Costo:** transcribir y sintetizar cuestan más que un mensaje de texto; lo acotan los límites por minuto, los topes diarios, el recorte a 1500 caracteres y el corte a 30 s. El tope global de gasto del proveedor sigue siendo del SPEC 23.

**Evaluación:** `npm run eval:assistant` corre los casos de `src/eval/assistant/cases.json` contra el modelo real con un catálogo y un carrito en memoria (no toca la base de datos), imprime una tabla, un resumen en JSON con el costo en tokens y guarda el detalle en `src/eval/assistant/results.json`. Pasa con ≥ 90 % de los casos y el 100 % de los de seguridad.

### Subida de imágenes

| Variable | Default | Descripción |
|---|---|---|
| `STORAGE_DRIVER` | `local` | `local` guarda en disco (desarrollo y tests, se sirve en `/uploads`); `s3` usa cualquier servicio compatible con S3 (Cloudflare R2, MinIO, AWS S3) |
| `LOCAL_UPLOADS_DIR` | `uploads` | Carpeta del almacén local (ignorada por git) |
| `PUBLIC_UPLOADS_URL` | `http://localhost:<PORT>/uploads` | URL pública base de los archivos, sin barra final. En producción, la del bucket o su CDN |
| `S3_ENDPOINT` | *(vacío)* | Endpoint del servicio S3 (vacío = AWS) |
| `S3_REGION` | `auto` | Región |
| `S3_BUCKET` | *(vacío)* | Bucket |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | *(vacío)* | Credenciales del bucket |
| `UPLOAD_MAX_BYTES` | `5242880` | Tamaño máximo de una subida (5 MB) |
| `UPLOAD_RATE_LIMIT_PER_MIN` | `10` | Subidas por usuario y minuto |
| `UPLOAD_ORPHAN_TTL_HOURS` | `24` | Horas tras las que se borra una subida que nada usa |

### Email SMTP (desarrollo con Mailpit)

En desarrollo, el `.env.example` apunta a **Mailpit** (servicio en `docker-compose.yaml`):

| Variable | Valor típico (dev) | Descripción |
|---|---|---|
| `SMTP_HOST` | `localhost` | Host SMTP. Vacío = emails solo en consola |
| `SMTP_PORT` | `1027` | Puerto host mapeado a Mailpit (`1027:1025`) |
| `SMTP_USER` | *(vacío)* | Mailpit no exige auth |
| `SMTP_PASS` | *(vacío)* | Mailpit no exige auth |
| `SMTP_FROM` | `Mercadito <noreply@mercadito.app>` | Remitente |

```bash
# Desde Mercadito_Backend/
docker compose up -d mailpit
# Inbox UI → http://localhost:8027
```

Los puertos host `1027` (SMTP) y `8027` (UI) evitan choques con otros Mailpit locales en `1025`/`1026`.

Para un proveedor real (staging/producción), configura `SMTP_*` con ese servicio (ej. Resend, SES).

---

## 10. Referencia de la API

### Documentación interactiva (OpenAPI / Swagger)

Con el servidor corriendo:

| URL | Contenido |
|---|---|
| `http://localhost:3000/docs` | Swagger UI: prueba los endpoints desde el navegador (botón **Authorize** con tu JWT de acceso) |
| `http://localhost:3000/docs.json` | Documento OpenAPI 3.1 (impórtalo en Postman, Insomnia o un generador de clientes) |

- Los cuerpos y *query params* de cada endpoint se generan **desde los esquemas Zod reales**, así que no se desactualizan. Las definiciones están en `src/docs/endpoints.ts`.
- Un test falla si agregas o quitas una ruta sin documentarla, o si `Mercadito.postman_collection.json` no coincide con la spec.
- Tras cambiar `src/docs/endpoints.ts` o un validador, regenera la colección de Postman con `npm run docs:export`.
- Por defecto `/docs` está activo, **excepto en producción** (`NODE_ENV=production`). Para forzarlo: `ENABLE_DOCS=true`; para apagarlo: `ENABLE_DOCS=false`.

Las tablas siguientes son un resumen; la referencia completa (esquemas de request y response, códigos de error) está en `/docs`.

### Health

| Método | Ruta | Auth | Descripción |
|---|---|---|---|
| `GET` | `/health` | Público | Verifica que el servidor responde |

### Auth

| Método | Ruta | Auth | Descripción |
|---|---|---|---|
| `POST` | `/auth/register` | Público | Registra un nuevo usuario (rol `user` por defecto). Exige `acceptTerms: true` (`400` si falta o es falso) y guarda cuándo y qué versión (`TERMS_VERSION`) aceptó |
| `POST` | `/auth/login` | Público | Login → retorna `token` (JWT de acceso, 15 min) y `refreshToken` |
| `POST` | `/auth/refresh` | Público | Body `{ "refreshToken" }` → nuevo `token` + nuevo `refreshToken` (rotativo). `401` si es inválido, expirado o ya usado |
| `POST` | `/auth/logout` | Público | Body `{ "refreshToken" }` → revoca la sesión (idempotente) |
| `POST` | `/auth/password/forgot` | Público | Solicitar reset de contraseña |
| `POST` | `/auth/password/reset` | Público | Confirmar nuevo password con token |
| `POST` | `/auth/password/change` | Usuario | Cambia la contraseña con la actual (`403` si es incorrecta, `429` tras varios intentos). Cierra las demás sesiones; envía el `refreshToken` de este dispositivo para conservarlo |

### Seller (perfil de vendedor)

| Método | Ruta | Auth | Descripción |
|---|---|---|---|
| `POST` | `/seller` | Usuario autenticado | Crear perfil de vendedor (`status: active`) |
| `GET` | `/seller/mine` | Seller activo | Ver mi perfil de vendedor |
| `PATCH` | `/seller/mine` | Seller activo | Editar mi perfil de vendedor |
| `DELETE` | `/seller/mine` | Seller activo | Eliminar perfil (falla si hay productos) |
| `GET` | `/seller/sales` | Seller (activo o suspendido) | Resumen de ventas de mi puesto. Query opcional: `from`, `to` (`YYYY-MM-DD` o ISO 8601; una fecha sola en `to` incluye todo el día), `tz` (zona IANA, por defecto `America/La_Paz`). Incluye `series` (ingresos por día/semana/mes) y `previous` (período anterior de igual duración) |
| `GET` | `/seller/notification-settings` | Seller (activo o suspendido) | Qué eventos recibo (`order:new`, `stock:low`, `review:new`) y el umbral de stock bajo (`lowStockThreshold`, solo lectura) |
| `PATCH` | `/seller/notification-settings` | Seller (activo o suspendido) | Activar/desactivar eventos. Body parcial, p. ej. `{ "stock:low": false }`. Un evento desactivado no se emite ni se guarda en el historial |
| `GET` | `/seller` | Admin | Listar todos los sellers |
| `PATCH` | `/seller/:id/status` | Admin | Cambiar status (`active` \| `suspended`) |

> **Qué cuenta como venta:** en `/seller/sales`, los ítems del propio seller en órdenes `paid`, `confirmed`, `shipped` o `delivered`. Las `pending` y `cancelled` no suman ingresos, pero aparecen en `ordersByStatus`. El monto `total` es un string decimal (`"42.00"`), igual que los precios.

### Productos

| Método | Ruta | Auth | Descripción |
|---|---|---|---|
| `GET` | `/product` | Público | Listar productos (filtros: `name`, `category`, `minPrice`, `maxPrice`, `startAt`, `endAt`). Cada producto trae `ratingAverage` (1 decimal, `null` sin reseñas) y `ratingCount`, calculados con una sola consulta agregada |
| `GET` | `/product/search` | Público | Búsqueda híbrida (vectorial + texto en español): `q` (1-200), `limit` (1-25, default 10), `category`, `includeOutOfStock`. Responde `{ mode: "hybrid" | "text", items }`; `text` significa que Voyage no está disponible. Con sesión se limita por usuario; sin sesión, por IP (más estricto) |
| `GET` | `/product/:id` | Público | Obtener un producto por ID |
| `GET` | `/product/mine` | Seller activo | Listar los productos propios |
| `POST` | `/product` | Seller activo | Crear producto |
| `PUT` | `/product/:id` | Seller activo (dueño) | Actualizar producto propio |
| `DELETE` | `/product/:id` | Seller activo (dueño) | Eliminar producto propio |

Categorías válidas: `verduras`, `frutas`, `panaderia`, `lacteos`, `artesanias`  
Unidades válidas: `kilogramo`, `unidad`, `frasco`, `litro`

### Asistente de compras

Todos los endpoints requieren sesión activa (JWT). Ver [Asistente de compras (OpenAI)](#asistente-de-compras-openai) para el funcionamiento y las variables.

| Método | Ruta | Descripción |
|---|---|---|
| `GET` | `/assistant/status` | **Público (sin JWT).** `{ enabled, model }`. `enabled: false` si no hay `OPENAI_API_KEY` |
| `GET` | `/assistant/conversations/:id` | Retoma una conversación: mensajes visibles (`user`, `assistant`, `action_event`) y acciones aún pendientes y no vencidas; nunca `tool_call` ni `tool_result`. `404` inexistente, vencida (24 h) o ajena |
| `POST` | `/assistant/messages` | Body `{ conversationId?, message (1-1000) }`. Responde `{ conversationId, reply, products, pendingActions }`. `400` body inválido · `404` conversación inexistente o ajena · `429` límite (con `Retry-After`) · `503` asistente desactivado o con fallo |
| `POST` | `/assistant/actions/:id/confirm` | Ejecuta una acción propuesta, una sola vez. `404` inexistente, vencida o ajena · `409` ya resuelta o carrito cambiado · `400` ya no aplica (p. ej. sin stock) |
| `POST` | `/assistant/actions/:id/reject` | Descarta la acción sin ejecutar nada. `404` · `409` ya resuelta |

### Carrito

Todos los endpoints requieren sesión activa (JWT).

| Método | Ruta | Descripción |
|---|---|---|
| `GET` | `/cart` | Ver el carrito (retorna `{ items: [] }` si está vacío) |
| `POST` | `/cart/add` | Agregar o aumentar un ítem — Body: `{ "productId": 1, "quantity": 2 }` |
| `PATCH` | `/cart/item/:itemId` | Actualizar cantidad de un ítem — Body: `{ "quantity": 3 }` |
| `DELETE` | `/cart/item/:itemId` | Eliminar un ítem del carrito |
| `DELETE` | `/cart` | Vaciar el carrito completo |
| `POST` | `/cart/checkout` | Crear los pedidos del carrito, **uno por puesto**, con el mismo `checkoutId` (descuenta stock, vacía carrito). Body: `{ "fulfillment": "pickup" | "delivery", "paymentMethod"?: "cash_on_delivery" | "qr_transfer", "address"?, "addressRef"?, "contactPhone"?, "note"? }`; `delivery` exige `address` y `addressRef`. Responde `201 { checkoutId, orders }` |

### Órdenes

Todos los endpoints requieren sesión activa (JWT).

| Método | Ruta | Auth | Descripción |
|---|---|---|---|
| `GET` | `/order` | Cualquiera | Mis compras, agrupadas por `checkoutId` (un pedido por puesto) |
| `GET` | `/order/:id` | Cualquiera | Detalle de una orden propia |
| `GET` | `/order/seller/mine` | Seller activo | Pedidos de su puesto, con los datos de entrega |
| `PATCH` | `/order/:id/status` | Seller activo dueño / Admin | Cambiar el estado. Body: `{ "status", "reason"? }`. Flujo: `pending → paid | confirmed | cancelled`, `paid → confirmed | cancelled`, `confirmed → shipped | cancelled`, `shipped → delivered`; `delivered` y `cancelled` son finales. Otra transición responde `409`; cancelar sin `reason` es `400`; pedido de otro puesto `403`. Un admin puede forzar un estado (queda marcado en el historial). Cada cambio se registra en `OrderEvent`, avisa y envía correo al comprador, y cancelar devuelve el stock en la misma transacción |
| `POST` | `/order/:id/cancel` | Comprador dueño | Cancelar su pedido mientras esté `pending` o `paid`. Body: `{ "reason"? }`. `404` si no es suyo, `409` si ya fue confirmado. El dinero ya pagado no se reembolsa: se coordina con el vendedor |
| `POST` | `/order/:id/payment-proof` | Comprador dueño | Adjuntar el comprobante de un pedido `qr_transfer`. Body: `{ "url" }`. `404` si no es suyo, `409` si no aplica |
| `PATCH` | `/order/:id/payment` | Seller activo dueño / Admin | Confirmar o rechazar el pago. Body: `{ "action": "confirm" | "reject", "reason"? }` (el motivo es obligatorio al rechazar). Al confirmar, un pedido `pending` pasa a `paid`. `403` si es de otro puesto, `409` si la transición no es válida |

Estados válidos: `pending` → `paid` → `confirmed` → `shipped` → `delivered` → `cancelled`

> Un seller solo puede actualizar órdenes que contengan al menos uno de sus productos.

### Usuarios

| Método | Ruta | Auth | Descripción |
|---|---|---|---|
| `GET` | `/user/profile` | Cualquiera | Perfil del usuario autenticado |
| `PATCH` | `/user/me` | Usuario | Edita nombre, apellido, teléfono, país y ciudad. Devuelve un token nuevo con el nombre al día |
| `POST` | `/user/me/terms` | Usuario | `{ acceptTerms: true }`: acepta los términos vigentes (cuentas anteriores o cuando cambia la versión). El token de acceso lleva `terms: false` hasta entonces |
| `POST` | `/user/me/email` | Usuario | Pide cambiar el correo (pide la contraseña). El correo nuevo recibe un enlace de un solo uso que vence (`EMAIL_CHANGE_TTL_MINUTES`, 60) |
| `POST` | `/user/me/email/confirm` | Usuario | `{ token }`: activa el correo nuevo; hasta entonces sigue valiendo el anterior |
| `DELETE` | `/user/me` | Usuario | Elimina la cuenta **anonimizándola** (pide la contraseña): los pedidos y reseñas quedan sin datos personales. Un vendedor debe antes no tener pedidos pendientes ni productos con stock |
| `GET` | `/user` | Admin | Listar usuarios (filtros: `firstName`, `lastName`, `email`, `role`, `country`, `city`) |
| `GET` | `/user/:id` | Autenticado | Obtener usuario por ID |
| `PATCH` | `/user/:id` | Admin | Actualizar datos de usuario |
| `DELETE` | `/user/:id` | Admin | Eliminar usuario |

### Reseñas

| Método | Ruta | Auth | Descripción |
|---|---|---|---|
| `POST` | `/review` | Usuario | Crear reseña (requiere orden con status `delivered`; una por usuario y producto) |
| `GET` | `/review/product/:productId` | Público | Reseñas paginadas (`page`, `limit` ≤ 50, default 10), la más reciente primero, con `average` y `count`. Cada autor aparece con su nombre y la inicial del apellido |
| `GET` | `/review/product/:productId/mine` | Usuario | `{ canReview, review }`: si puede calificar (pedido entregado, sin reseña) y su reseña, si existe |
| `GET` | `/review/pending` | Usuario | Ids de productos entregados que aún no calificó |
| `PATCH` | `/review/:id` | Autor | Editar `rating` y/o `comment` (`403` si es de otra persona) |
| `DELETE` | `/review/:id` | Autor | Borrar la reseña propia (el promedio se recalcula solo: nunca se guarda) |

Body de creación: `{ "productId": 5, "rating": 4, "comment": "Excelente" }` (rating: 1–5, comentario de hasta 500 caracteres)

### Contacto

| Método | Ruta | Auth | Descripción |
|---|---|---|---|
| `POST` | `/contact` | Público | `{ name, email, subject, message }`: envía el mensaje al equipo por correo (texto plano, no se guarda) y responde `204`. Límite por IP y hora (`429` con `Retry-After`) |

### Administración y moderación

Todas exigen rol `admin` (`403` para cualquier otro usuario). El rol se lee de la base de datos, no del token. Cada acción queda en el registro con quién, cuándo, sobre qué y el motivo, en la misma transacción.

| Método | Ruta | Descripción |
|---|---|---|
| `GET` | `/admin/users` | Usuarios paginados (20 por página). Query: `q` (nombre o correo), `role`, `status`, `page` |
| `GET` | `/admin/users/:id` | Detalle: datos, puesto si es vendedor, cantidad de pedidos y de reseñas |
| `PATCH` | `/admin/users/:id/status` | `{ status: "active" | "suspended", reason }`. Una cuenta suspendida no puede iniciar sesión (`403`) ni renovar el token, y su sesión abierta se cierra. Un admin no puede suspenderse ni suspender al último admin activo (`409`) |
| `GET` | `/admin/products` | Todos los productos, ocultos o no. Query: `q`, `sellerId`, `category`, `hidden`, `page` |
| `PATCH` | `/admin/products/:id/visibility` | `{ hidden, reason }`. Un producto oculto sale del catálogo, la búsqueda, el detalle público, el carrito y el asistente, pero no se borra. Su dueño lo sigue viendo con el motivo y recibe un aviso (`product:hidden` / `product:shown`) |
| `DELETE` | `/admin/reviews/:id` | `{ reason }`. Elimina la reseña; el promedio se recalcula solo porque se calcula al leer |
| `GET` | `/admin/audit` | Registro de acciones, de la más reciente a la más antigua, paginado |

> **Suspensión inmediata:** al suspender se marca la cuenta en Redis (`suspended:<id>`) y el middleware de sesión rechaza sus access tokens al instante; si Redis no responde, deja pasar la petición. No hay forma de crear un admin por la API: se asigna el rol `admin` en la base de datos.

### Imágenes

| Método | Ruta | Auth | Descripción |
|---|---|---|---|
| `POST` | `/upload/image` | Usuario | Sube una imagen (`multipart/form-data`, campo `file`): JPG, PNG o WebP de hasta 5 MB. Responde `201 { id, url, thumbUrl }` |

- El tipo se valida por el **contenido** del archivo (un `.exe` renombrado a `.jpg` responde `400`; más de 5 MB, `413`; demasiadas subidas, `429` con `Retry-After`).
- Se corrige la orientación, se **quitan los metadatos** (ubicación, dispositivo) y se reconvierte a WebP: 1600 px de lado como máximo y una miniatura de 400 px.
- Use la `url` devuelta como `image` de un producto, `avatarUrl` del puesto o `paymentQrUrl`. Una URL de **otra** persona se rechaza con `400`; las URL externas antiguas siguen funcionando.
- Una subida que nada usa se borra a las 24 horas (limpieza cada hora).

---

## 11. Autenticación y roles

El sistema usa **JWT (Bearer token)**. Incluye el token en cada request protegido:

```
Authorization: Bearer <tu_token>
```

### Sesión: access token + refresh token

- El **access token** (JWT) dura **15 minutos** (`ACCESS_TOKEN_TTL`) y se envía en `Authorization: Bearer`.
- El **refresh token** es opaco, dura **7 días** (`REFRESH_TOKEN_TTL_SECONDS`) y se guarda en Redis solo como hash.
- Cada `POST /auth/refresh` **rota** el refresh token: el anterior deja de servir. Usar un refresh token ya usado se interpreta como robo y **revoca toda esa sesión**.
- Los datos del access token (`role`, `sellerId`) se recalculan desde la base de datos en cada refresh, así que un cambio como crear el perfil Seller se refleja sin volver a iniciar sesión.
- Si Redis falla, `/auth/refresh` responde `500` (no `401`), para que los clientes no descarten una sesión válida.
- Dos refresh simultáneos con el mismo token (por ejemplo, dos pestañas a la vez) cuentan como reutilización y cierran la sesión. El frontend evita esto compartiendo un único refresh en curso.

### Roles y capacidades

| Rol / perfil | Cómo obtenerlo | Capacidades principales |
|---|---|---|
| `user` | Registro por defecto | Comprar, carrito, reseñas de productos entregados |
| Perfil `Seller` | `POST /seller` | Publicar productos, gestionar órdenes de venta |
| `admin` | Asignar desde Prisma Studio | Gestión de usuarios y sellers (no vende) |

Cualquier usuario autenticado puede comprar. Para vender hay que crear un perfil Seller:

```bash
POST /seller
Authorization: Bearer <jwt>
{ "businessName": "Puesto de Ana", "description": "...", "location": "Pasillo 3" }
```

La respuesta incluye un JWT nuevo con `sellerId`; si el cliente no lo guarda, el siguiente `POST /auth/refresh` lo trae.

---

## 12. Socket.IO — Tiempo real

El servidor Socket.IO comparte el mismo puerto HTTP. La conexión **requiere autenticación JWT**.

### Conectar desde el cliente

```js
const socket = io("http://localhost:3000", {
  auth: { token: "<tu_jwt>" }, // JWT sin el prefijo "Bearer " (con header Authorization sí lleva "Bearer ")
  transports: ["websocket"],
});

// Unirse a la sala personal para recibir notificaciones
socket.on("connect", () => {
  socket.emit("register", "TU_USER_ID");
});

// Escuchar actualizaciones de órdenes
socket.on("order:status", (payload) => {
  console.log("order:status", payload);
});
```

> El servidor rechaza la conexión si el token es inválido o está expirado.

### Eventos

Todos se emiten a la sala personal `user:<id>` y además se guardan en el historial (ver [Notificaciones](#notificaciones)).

| Evento | Destinatario | Cuándo | Payload |
|---|---|---|---|
| `order:status` | Comprador y vendedores del pedido | Cada cambio de estado del pedido | `{ orderId, status, reason?, audience? }` (`audience`: `buyer` o `seller`, a quién va dirigido) |
| `order:new` | Cada vendedor involucrado | Checkout exitoso (solo sus ítems) | `{ orderId, buyerName?, items: [{ productId, name, quantity }] }` |
| `stock:low` | Vendedor del producto | Tras una venta, el stock queda ≤ `LOW_STOCK_THRESHOLD` (incluye `0`) | `{ productId, name, stock, threshold }` |
| `review:new` | Vendedor del producto | Se crea una reseña | `{ productId, name, rating }` |
| `notifications:read` | El mismo usuario (otras pestañas) | Marca una o todas como leídas | `{ id }` o `{ all: true }` (no se guarda en el historial) |

Las notificaciones son *best-effort*: si el socket no está inicializado o falla el guardado del historial, el flujo de negocio (checkout, reseña) no se interrumpe.

### Notificaciones

Historial persistente de los eventos anteriores. Todas las rutas requieren JWT y solo devuelven las notificaciones del usuario autenticado.

| Método | Ruta | Descripción |
|---|---|---|
| `GET` | `/notification` | Listar (más recientes primero). Query: `page` (default `1`), `limit` (default `20`, máx. `50`), `unread=true` |
| `PATCH` | `/notification/read-all` | Marcar todas como leídas |
| `PATCH` | `/notification/:id/read` | Marcar una como leída (`404` si no es del usuario) |

La respuesta de `GET /notification` incluye `data: { items, total, unread, unreadCount, page, limit }`: `unread` y `unreadCount` son el total de avisos sin leer del usuario (todas las páginas), no solo los de la página.

---

## 13. Email

Las notificaciones de email (confirmación de orden, reset de contraseña) usan BullMQ para encolarse y enviarse en segundo plano.

- **Sin `SMTP_HOST`**: los emails se imprimen en la consola del servidor.
- **Desarrollo con Mailpit**: `docker compose up -d mailpit`, UI en `http://localhost:8027`, SMTP en `localhost:1027` (ver `.env.example`). Flujo típico: `POST /auth/password/forgot` → correo en la inbox de Mailpit → link a `http://localhost:4200/reset-password?token=...`.
- **Producción / staging**: configura `SMTP_*` con un proveedor real (Resend, SES, etc.).

---

## 14. Estructura del proyecto

```
Mercadito_Backend/
├── docker-compose.yaml
├── .env.example
├── prisma/
│   ├── schema.prisma
│   └── migrations/
├── src/
│   ├── main.ts                      # Bootstrap del servidor
│   ├── config/
│   │   ├── env.config.ts            # Variables de entorno tipadas
│   │   ├── prisma.ts                # Cliente Prisma singleton
│   │   ├── server.routes.ts         # Montaje de rutas
│   │   └── socket.ts                # Socket.IO con auth JWT
│   ├── docs/
│   │   ├── endpoints.ts             # Catálogo de endpoints (fuente de la spec OpenAPI)
│   │   ├── schemas.ts               # Modelos de respuesta y validadores solo-documentación
│   │   ├── openapi.ts               # Genera el documento OpenAPI desde Zod
│   │   ├── postman.ts / export.ts   # Colección de Postman derivada de la spec
│   │   └── docs.router.ts           # /docs (Swagger UI) y /docs.json
│   ├── middleware/
│   │   ├── userSesion.middleware.ts  # Verifica JWT
│   │   └── userRole.middleware.ts   # Verifica rol y lo adjunta a req.user
│   ├── modules/
│   │   ├── auth/                    # Register, login, password reset
│   │   ├── products/                # CRUD + schemas Zod
│   │   ├── users/                   # Perfil y gestión (admin)
│   │   ├── carts/                   # Carrito + checkout
│   │   ├── orders/                  # Órdenes del buyer y seller
│   │   ├── reviews/                 # Reseñas post-entrega
│   │   ├── notifications/           # Historial de notificaciones
│   │   ├── search/                  # Búsqueda híbrida (pgvector + texto)
│   │   ├── assistant/               # Asistente de compras: LLM, herramientas, acciones pendientes
│   │   └── healthCheck/             # GET /health
│   ├── tools/
│   │   ├── mailQueue.tool.ts        # BullMQ + nodemailer
│   │   ├── mailTemplates.tool.ts    # HTML/text de emails transaccionales
│   │   ├── passwordReset.tool.ts    # Tokens Redis
│   │   ├── notify.tool.ts           # Guardar y emitir notificaciones (Socket.IO)
│   │   ├── crypto.tool.ts           # bcrypt
│   │   └── jwt.tool.ts              # Generación de tokens
│   └── __tests__/                   # Tests con Vitest
│       ├── auth.test.ts
│       ├── checkout.test.ts
│       └── reviews.test.ts
└── vitest.config.ts
```

---

## Licencia

ISC — ver [LICENSE](./LICENSE)
