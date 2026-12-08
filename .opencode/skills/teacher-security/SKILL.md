# Skill: Teacher Security (Vial interactivo)

Skill de cumplimiento para el rol **docente/anfitrión**. Se activa siempre que se crea, controla, pausa, cierra o administra una partida, o cuando se edita el cuestionario o se consultan resultados.

> Esta skill es específica de este repo. Las políticas se aplican en `server/teacherSecurity.ts` (Express) y el núcleo portable en `src/utils/teacherSecurity.ts`. En Vercel solo se sirve `dist/`: el modo estático se documenta explícitamente como **no autenticado por servidor**.

## Reglas obligatorias

1. **Identidad:** ningún docente crea ni controla salas de forma anónima. Login con correo + contraseña, sesión firmada HMAC-SHA256 con `exp` (8 h), `jti` revocable y rate limit de 5 intentos/10 min.
2. **RBAC + propiedad:** todo endpoint de control exige `role === 'teacher'` y `hostId === user.id` (o `roomIds` autorizados). Un alumno o un usuario sin rol docente recibe `401`/`403`. La verificación ocurre en servidor, nunca solo en la UI.
3. **Sala y PIN:** PIN de 6 dígitos generado con muestreo por rechazo (`crypto.getRandomValues`). Transiciones permitidas: `lobby → active → paused → active | finished`; `finished` es terminal. Los comandos fuera de estado se rechazan con `409`.
4. **Eventos en tiempo real:** el SSE acepta un `token` docente y lo valida; el cliente envía el token en `POST /api/game/stage` y `/api/game/score`. Los alumnos no envían credenciales de docente.
5. **Higiene:** se sanitizan títulos, enunciados, opciones y configuraciones (`sanitizeText`, `sanitizeQuiz`). No se exponen respuestas correctas antes de `finished`.
6. **Auditoría:** cada acción sensible se registra con `at`, `teacherId`, `roomId`, `action`, `result` (`permitido`/`denegado`) y cadena `hash`/`prevHash`.
7. **Descarga / instalación en dispositivo nuevo:** antes de instalar la PWA o descargar el HTML autónomo se exige sesión docente y se emite un **grant público firmado** ligado al `deviceId` (`POST /api/teacher/install/grant`), con rate limit y auditoría. El HTML/PWA solo contiene material público (sin secretos, correos ni contraseñas).
8. **Cuenta maestra → subcuentas:** el rol `master` crea subcuentas docentes con correo/contraseña propios y código `SUB-XXXX-XXXX`. Solo la maestra puede listarlas, crearlas, activarlas/desactivarlas, regenerar su código y **eliminarlas** (`requireMaster`). Desactivar o eliminar revoca **todas** las sesiones activas de esa subcuenta; al eliminar se borra su cuenta de login. Un docente normal recibe `403`.
9. **Ingreso con código de subcuenta:** el login exige el campo `subaccountCode` a cuentas creadas por la maestra; sin él o con un código erróneo se deniega (`subaccount_code_required` / `invalid_subaccount_code`). La cuenta maestra no lo necesita. Así nadie usa la app sin que la maestra comparta el código.

## Flujo de verificación (Compliance Gate)

- `src/components/TeacherGate.tsx` detecta si existe backend (`/api/health` con JSON). Si lo hay, exige login; si no, muestra aviso de modo estático y exige código local (solo UX).
- `TeacherGate` guarda el token en `sessionStorage` y lo inyecta en `syncChannel` para las acciones de control.
- Antes de despachar, el profesor debe completar el gate; la interfaz de control queda bloqueada hasta entonces.
- `src/utils/installGuard.ts` aplica el gate a **instalar PWA** y **descargar HTML**: con backend pide un grant firmado; sin backend usa el código local y registra la limitación. `InstallAppModal` muestra el dispositivo detectado y bloquea ambos botones hasta la autorización.

## Comandos

```bash
bun install                        # dependencias
node --import tsx --test tests/*.test.ts   # pruebas de seguridad
npm run lint                       # tsc --noEmit
```

## Variables de entorno (nunca hardcodear)

| Variable | Uso |
|---|---|
| `TEACHER_SESSION_SECRET` | Secreto HMAC para firmar tokens (obligatorio en producción) |
| `TEACHERS_JSON` | `[{id,email,salt,hash,roomIds,role}]` con `role: "master"` para la cuenta maestra; `hash` PBKDF2 en base64 |
| `DEV_TEACHER_EMAIL` / `DEV_TEACHER_PASSWORD` | Solo desarrollo local, se hashean al arrancar |
| `TEACHER_LOGIN_MAX` / `TEACHER_LOGIN_WINDOW_MS` | Ajustes de rate limit (valores por defecto en el código) |

Para generar un hash de docente: `node --import tsx scripts/hash-teacher-password.ts <password>`.

## Anti-patrones

- Confiar en `?role=host` de la URL como autorización.
- Guardar tokens en `localStorage` persistente (usar `sessionStorage`).
- Enviar la respuesta correcta en `QUESTION_START`.
- Permitir `finished → active`.
- Dar por válido un token sin verificar `exp`, `role` y propiedad de la sala.
- Creer que el gate del cliente sustituye al servidor en el despliegue estático.
- Incluir `TEACHER_SESSION_SECRET`, correos o contraseñas dentro del HTML descargable o de la PWA (solo el grant público firmado).
