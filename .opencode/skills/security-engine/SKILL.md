# Skill: Security Engine — Esquema maestro/subcuentas

> Blueprint reutilizable de seguridad para sistemas de **control docente/anfitrión** (maestro + subcuentas) en proyectos OpenCode que requieran este tipo de protección. Se activa al diseñar, implementar o auditar cualquier feature que implique autenticación de profesores, control de salas, juegos en tiempo real, instalación o administración de docentes.

## Propósito y alcance

Este skill captura el **esquema de seguridad validado** del sistema de cuentas maestras y subcuentas (Control Vial / Vial interactivo) para aplicarlo en otros proyectos OpenCode que necesiten:

- Un control de acceso restringido a un rol docente/anfitrión.
- Una jerarquía **cuenta maestra → subcuentas docentes**.
- Control de salas, quiz y resultados con autenticación.
- Instalación/descarga con autorización.
- Auditoría y rate limiting.

Alcance: este skill contiene **únicamente el esquema de seguridad** (threat model, controles, blueprint, anti-patrones, limitaciones). **No incluye** procedimientos de UI, flujos de feature ni pasos de implementación no relacionados con seguridad.

No sustituye a la skill específica del repo (`teacher-security`) cuando exista; esta skill define el **esquema genérico** que esa skill y futuras skills deben seguir.

## Threat model (resumen)

| Actor | Amenaza | Mitigación del esquema |
|---|---|---|
| Anónimo | Control de sala sin identidad | Login obligatorio; sin sesión → `401` |
| Docente sin rol válido | Control ajeno a sala | `requireRoomOwnership`; sala ajena → `403` |
| Cuenta maestra | Acceso no autorizado a endpoints de subcuentas | `requireMaster` en CRUD de subcuentas |
| Subcuenta | Entrar sin código / código robado-reusado | `subaccountCode` obligatorio en login; rotación/regeneración |
| Cualquiera | Fuerza bruta / credential stuffing | Rate limit login (5/10 min) + PBKDF2 |
| Docente | Exfiltración de token/secretos | Token HMAC con `exp`/`jti`; secrets solo en env; no en HTML/PWA |
| Dispositivo nuevo | Instalación/descarga no autorizada | Install grant firmado + rate limit + auditoría |
| Manipulación de estado | Transiciones inválidas | Máquina de estados server-side (`409` para inválidas) |

## Esquema de seguridad implementado (controles)

1. **Identidad y sesión**
   - Token: firma HMAC con claims `{ sub, email, role, roomIds, iat, exp, jti }`; `exp` (8 h por defecto); JTI revocable.
   - Contraseñas: PBKDF2 (SHA-256, salt, hash) + comparación en tiempo constante.
   - Rate limit de login: 5 intentos / 10 min (ajustable).
   - Token en `sessionStorage`; nunca `localStorage`.

2. **Autorización y propiedad**
   - Middlewares: `requireTeacher`, `requireRoomOwnership`, `requireMaster`.
   - Respuestas: `401` sin sesión, `403` rol/sala no autorizada, `409` transición inválida.

3. **Sala, PIN y estado**
   - PIN de 6 dígitos con `crypto.getRandomValues` + muestreo por rechazo.
   - Máquina de estados: `lobby → active → paused → active | finished`; `finished` terminal.

4. **Eventos en tiempo real**
   - SSE/actions de control exigen token docente válido; el token viaja en el cliente hacia el servidor (POST stage/score).

5. **Higiene**
   - `sanitizeText` / `sanitizeQuiz` aplicados; respuestas correctas ocultas hasta `finished`.

6. **Auditoría**
   - Evento: `{ at, teacherId, roomId, action, result }` con cadena `hash`/`prevHash`.

7. **Instalación / descarga**
   - `POST /install/grant` con sesión docente, `deviceId`, `scope`, `exp`; grant público firmado; rate limit; auditoría. El HTML/PWA solo lleva material público.

8. **Maestra → subcuentas**
   - `TEACHERS_JSON` con al menos un `role: "master"`.
   - CRUD de subcuentas solo con `requireMaster`.
   - Subcuenta: email/contraseña propios, código `SUB-XXXX-XXXX`, `deviceLimit`, estado.
   - Login subcuenta exige `subaccountCode`; maestro no lo requiere.
   - Desactivar/eliminar revoca JTI y bloquea login.

## Blueprint de implementación (fases)

Para aplicar el esquema en un proyecto nuevo:

1. **Fase A — Servicios núcleo (portables):**
   - Token service: sign/verify HMAC, claims, expiración, JTI revocation set.
   - Password service: PBKDF2 + salt + constant-time compare.
   - Rate limiter: fixed/window.
   - Audit chain: hash-chained entries.

2. **Fase B — Autorización:** middlewares de rol y propiedad.

3. **Fase C — Sala/PIN/estado:** máquina de estados.

4. **Fase D — Realtime:** validación de token en acciones.

5. **Fase E — Install:** grants firmados.

6. **Fase F — Maestro/subcuentas:** CRUD, codes, revocación.

## Variables de entorno (nunca hardcodear)

- `TEACHER_SESSION_SECRET` — secreto HMAC (obligatorio en producción).
- `TEACHERS_JSON` — array de cuentas `[{id,email,salt,hash,roomIds,role}]`, con `role: "master"`.
- `DEV_TEACHER_EMAIL` / `DEV_TEACHER_PASSWORD` — solo dev local (se hashean al arrancar).

## Anti-patrones (prohibidos)

- Confiar en `?role=host` como autorización.
- Guardar tokens en `localStorage` persistente.
- Exponer respuestas correctas antes de `finished`.
- Permitir transiciones fuera de la máquina de estados.
- Dar por válido token sin verificar `exp`, `role` y propiedad.
- Incluir secrets/correos/contraseñas en HTML/PWA (solo grant firmado).
- Omitir rate limit en login/instalación.

## Limitaciones conocidas del esquema

- Sesiones y auditoría viven en memoria (no persisten sin base de datos).
- Subcuentas persisten en archivo (`SUBACCOUNTS_FILE`, por defecto `data/subaccounts.json`): se cargan al arrancar y se guardan en cada mutación (crear/activar/desactivar/regenerar código/eliminar). En serverless (Vercel) el filesystem es efímero sin DB.
- Sin MFA en el esquema base.
- Rate limit por IP detrás de proxy puede compartirse.
- Token en `sessionStorage` → superficie XSS.

## Comandos

```bash
bun install
node --import tsx --test tests/*.test.ts   # pruebas de seguridad
node node_modules/typescript/bin/tsc --noEmit
node .opencode/skills/security-engine/verify.mjs
```

## Referencias

- Skill app-specific: `.opencode/skills/teacher-security` (gate UI, panel de subcuentas, docs `SECURITY_TEACHER.md`).
- Implementación actual: `src/utils/teacherSecurity.ts`, `server/teacherSecurity.ts`, `src/components/TeacherGate.tsx`, `src/components/SubaccountsPanel.tsx`, `src/utils/installGuard.ts`.
