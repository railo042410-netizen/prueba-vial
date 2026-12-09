# Security Engine — Esquema maestro/subcuentas (checklist de aplicación)

Aplicar este checklist al crear o modificar un sistema de control docente/anfitrión en un proyecto nuevo.

## Identidad y sesión
- [ ] Login con correo + contraseña (PBKDF2, salt, hash, constant-time compare).
- [ ] Token HMAC con `exp`, `iat`, `jti`, `role`, `roomIds`; expiración y revocación implementadas.
- [ ] Rate limit de login (5/10 min) con `Retry-After` en `429`.

## Autorización
- [ ] Middleware `requireTeacher` + `requireRoomOwnership` en endpoints de control.
- [ ] Middleware `requireMaster` en endpoints de administración de subcuentas.
- [ ] Respuestas correctas: `401` sin sesión, `403` sin permiso, `409` transición inválida.

## Subcuentas
- [ ] `TEACHERS_JSON` (o equivalente) con al menos un `role: "master"`.
- [ ] Subcuentas con email/contraseña propios, código `SUB-XXXX-XXXX`, estado, device limit.
- [ ] Login de subcuenta exige `subaccountCode`; código incorrecto/ausente → `403`.
- [ ] Maestro no requiere código.

## Sala / juego / realtime
- [ ] PIN con `crypto.getRandomValues` + muestreo por rechazo.
- [ ] Máquina de estados server-side.
- [ ] Acciones realtime validan token.

## Higiene / auditoría / instalación
- [ ] Sanitización de inputs.
- [ ] Auditoría encadenada (`hash`/`prevHash`).
- [ ] Install grant firmado + rate limit + auditoría.

## Verificación
- [ ] Pruebas unitarias de token, password, rate limit, auditoría, subcuentas.
- [ ] Lint (`tsc --noEmit`) en verde.
- [ ] Skill docs y checklist actualizados.

## Limitaciones aceptadas (documentar en el proyecto destino)
- Sin persistencia en memoria serverless (sesiones/subcuentas) sin base de datos.
- Sin MFA en el esquema base.
- Token en `sessionStorage` (superficie XSS).
