# Seguridad del docente en Vial interactivo

Implementación de la skill `.opencode/skills/teacher-security/`.

## Actores y permisos

| Acción | Docente autenticado | Alumno | Anónimo |
|---|:---:|:---:|:---:|
| Crear sala / regenerar PIN | ✅ | ❌ | ❌ |
| Iniciar, pausar, reanudar, cerrar pregunta | ✅ | ❌ | ❌ |
| Expulsar participante | ✅ | ❌ | ❌ |
| Editar quiz | ✅ | ❌ | ❌ |
| Ver resultados completos | ✅ (tras `finished`) | ❌ | ❌ |
| Responder | ✅ | ✅ | ❌ |

## Arquitectura de la seguridad

- `src/utils/teacherSecurity.ts`: núcleo portable (WebCrypto) — tokens HMAC-SHA256, PBKDF2, PIN con muestreo por rechazo, máquina de estados, sanitización, rate limiter y auditoría encadenada.
- `server/teacherSecurity.ts`: router Express y middleware `requireTeacher` / `requireRoomOwnership`. Endpoints bajo `/api/teacher/*`. Protege además `/api/game/stage` y `/api/game/score` cuando hay credenciales configuradas.
- `src/components/TeacherGate.tsx`: Compliance Gate de la interfaz. Con backend exige login; sin backend muestra aviso explícito de modo estático.
- `src/utils/syncChannel.ts`: inyecta `Authorization: Bearer <token>` en acciones de control y `token` en SSE del host.
- Los alumnos siguen usando `join`/`answer`/SSE **sin cambios de latencia**.

## Configuración

Copia `.env.example` a `.env.local` y ajusta:

```bash
TEACHER_SESSION_SECRET="<secreto-largo-aleatorio>"
TEACHERS_JSON='[{"id":"docente-1","email":"docente@cea.edu.co","salt":"<base64>","hash":"<base64>","roomIds":["*"]}]'
DEV_TEACHER_EMAIL="docente@cea.edu.co"   # solo desarrollo
DEV_TEACHER_PASSWORD="..."               # solo desarrollo
```

Generar salt/hash:

```bash
node --import tsx scripts/hash-teacher-password.ts 'MiClaveSegura'
```

Nunca commitear `.env.local`, contraseñas ni `TEACHER_SESSION_SECRET`.

## Modo estático (Vercel)

Vercel sirve solo `dist/`, por lo que **no existen** los endpoints Express. En ese modo el gate solo bloquea la UI local: no hay autenticación ni autorización server-side. Para producción con seguridad real hace falta desplegar el backend (Express o serverless con base de datos) y configurar las variables anteriores.

## Verificación

```bash
node --import tsx --test tests/*.test.ts
node .opencode/skills/teacher-security/verify.mjs
npm run lint
```
