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

## Descarga / instalación en un dispositivo nuevo

- `src/utils/installGuard.ts` intercepta **instalar PWA** y **descargar HTML**.
- Con backend: `POST /api/teacher/install/grant` exige sesión docente, valida el `deviceId`, aplica rate limit (10/min) y devuelve un **grant público firmado** (`teacherId`, `deviceId`, `scope`, `iat`, `exp`, `nonce`). El HTML/PWA incluye solo ese material firmado (`window.__VIAL_INSTALL_GRANT__`), nunca secretos.
- Cada intento se audita con resultado `permitido`/`denegado`; el modal muestra el dispositivo detectado.
- Sin backend: el gate exige el código local y deja aviso explícito de que no hay autorización server-side.

## Cuenta maestra y subcuentas

- La cuenta con `role: "master"` en `TEACHERS_JSON` (o la primera, por compatibilidad) administra subcuentas.
- Endpoints maestros: `GET/POST /api/teacher/subaccounts`, `POST /api/teacher/subaccounts/:id/{activate|deactivate|code}`. Todos pasan por `requireTeacher` + `requireMaster`.
- Cada subcuenta tiene correo/contraseña propios (hash PBKDF2), código `SUB-XXXX-XXXX`, `deviceLimit` y estado `active|inactive`.
- **Ingreso:** el login del instructor pide además el código `SUB-XXXX-XXXX` que entrega la cuenta maestra; sin él o con uno erróneo se niega el acceso. La cuenta maestra entra solo con su correo/contraseña.
- **Desactivar** revoca todas las sesiones activas (`jti`) y bloquea el login; **activar** lo restaura. Regenerar código invalida el anterior para compartir.
- En la interfaz, el botón **“Subcuentas”** solo aparece en el lobby de la cuenta maestra; permite crear, activar/desactivar, generar un código nuevo y **eliminar** (con confirmación). Al eliminar se revocan sus sesiones y desaparece su acceso.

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

## Activar la cuenta maestra en Vercel

La cuenta maestra **no existe** hasta que configuras las variables de entorno del proyecto. Sin ellas el login responde `invalid_credentials` y el botón “Subcuentas” no aparece.

1. Genera el hash de la contraseña maestra:
   ```bash
   node --import tsx scripts/hash-teacher-password.ts 'TU_CLAVE_SEGURA'
   ```
   Copia `salt` y `hash`.
2. Añade las variables en Vercel (CLI o dashboard → Settings → Environment Variables, Production):
   ```bash
   vercel env add TEACHER_SESSION_SECRET production
   vercel env add TEACHERS_JSON production
   ```
   Valor de `TEACHERS_JSON`:
   ```json
   [{"id":"maestro-1","email":"docente@cea.edu.co","salt":"<salt>","hash":"<hash>","roomIds":["*"],"role":"master"}]
   ```
3. Redespliega: `vercel --prod`.
4. Abre https://prueba-vial.vercel.app, inicia sesión con ese correo/clave. El botón **“Subcuentas”** aparece en el lobby porque `/api/teacher/me` devuelve `role: "master"`.

La función serverless `api/teacher.ts` ya está desplegada y enruta `/api/teacher/*`.

## Verificación

```bash
node --import tsx --test tests/*.test.ts
node .opencode/skills/teacher-security/verify.mjs
npm run lint
```
