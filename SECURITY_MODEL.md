# Modelo de seguridad adaptado: cuenta maestra → subcuentas

Aplicación del patrón maestro → subcuentas a **Vial interactivo**. Las rutas y nombres del modelo original pertenecen a otro proyecto; aquí se adaptan a esta SPA.

## Actores y permisos

| Actor | Credencial | Alcance |
|---|---|---|
| Cuenta maestra (host/profesor) | Sesión local del navegador + PIN de la sala | Lobby, preguntas, resultados, auditoría, revocación |
| Subcuenta (alumno) | `playerId` + `deviceId` + `sessionHash` guardados cifrados | Solo su respuesta y su puntaje |
| HTML autocontenido | PIN + canal ntfy (sin credenciales del maestro) | Solo su sesión de alumno |

## Controles aplicados

1. **Identidad = sesión + dispositivo.** `vialkahoot_device_id_v1` (UUID) se envía en `STUDENT_JOIN` y `STUDENT_ANSWER`. El host rechaza un `playerId` conocido que intente entrar desde otro `deviceId` (`device.mismatch`).
2. **Token hasheado.** El alumno genera un token aleatorio de 256 bits; al host solo llega `sessionHash = SHA-256(token)`. La comparación usa `safeEqual` (tiempo constante).
3. **Caché cifrada.** `vialkahoot_student_session_<pin>` se guarda con **PBKDF2 (120.000 iteraciones, SHA-256) → AES-GCM**, con clave derivada de `PIN + deviceId`. Un archivo copiado a otro equipo no se puede descifrar ni restaurar. Migración automática del formato JSON antiguo.
4. **Auditoría con cadena de integridad.** Cada evento lleva `hash = SHA-256(prevHash|pin|subId|action|detail|deviceId|at)` y `prevHash`. El panel «Auditoría» del host muestra los eventos y valida la cadena. Tope: 2000 entradas.
5. **Kill switch.** El botón «Expulsar» del lobby añade el dispositivo a `vialkahoot_revoked_<pin>`, elimina al jugador, envía `ACCESS_REVOKED` y cierra la sesión del alumno en ese equipo. Un intento posterior se registra como `access.revoked.join`.
6. **CORS reflectivo** y `X-Content-Type-Options: nosniff` en la API Express local; `OPTIONS` responde `204`.
7. **Reconexión segura.** Solo se restaura la sesión si el `deviceId` cacheado coincide con el actual; el host reenvía el puntaje autoritativo mediante `PLAYER_STATE`.

## Límites conocidos (importante)

- **Vercel sirve solo `dist/`**: aquí no hay servidor ni RLS. La autorización real del modelo (middleware server-side, sesiones en base de datos, throttle distribuido) **no existe en producción**. Estos controles endurecen el cliente y el backend Express local, pero un usuario con acceso al cliente puede manipular su propio `localStorage`.
- Para un despliegue con seguridad real haría falta una base de datos y funciones serverless (supabase/Postgres o equivalente), con `service_role` solo en el servidor. No se ha añadido infra nueva.
- El `deviceId` no es antifraude: limita activaciones, no sustituye a un servidor.

## Verificación mínima ejecutada

- `tsc --noEmit` y build de Vite sin errores.
- Migración de sesión antigua → caché cifrada sin perder identidad/puntaje.
- Rechazo de `deviceId` distinto y de dispositivo revocado.
- Panel de auditoría con cadena válida.

## Checklist pendiente (requiere backend)

- Tokens hasheados en servidor, throttle persistente, cookies `HttpOnly/Secure`, expiración de sesiones, respaldos saneados y cron protegido.
