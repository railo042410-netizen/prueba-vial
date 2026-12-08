# Compliance Gate — Teacher Security

Marcar antes de cualquier cambio que toque autenticación, salas, control de juego, quiz o resultados.

## Identidad y sesión
- [ ] El docente inicia sesión; no existe creación/control anónimo de salas.
- [ ] Token HMAC con `exp`, `iat`, `jti`, `role` y `roomIds`; se verifica firma y expiración en servidor.
- [ ] `jti` revocable en logout; token guardado en `sessionStorage`, nunca en `localStorage`.
- [ ] Rate limit de login (5/10 min) con `Retry-After` en `429`.
- [ ] Contraseñas hasheadas con PBKDF2 y comparación en tiempo constante.

## Autorización y propiedad
- [ ] Middleware `requireTeacher` + `requireRoomOwnership` en cada endpoint de control.
- [ ] `401` para sin sesión, `403` para rol inválido o sala ajena.
- [ ] Un alumno o usuario autenticado sin rol docente no puede invocar `/api/teacher/*` ni `/api/game/stage|score`.

## Sala, PIN y eventos
- [ ] PIN generado con `crypto.getRandomValues` y muestreo por rechazo (no `Math.random`).
- [ ] Máquina de estados aplicada en servidor; transiciones inválidas devuelven `409`.
- [ ] SSE valida `token` docente cuando se envía; el cliente adjunta token en acciones de control.
- [ ] La ruta de respuesta del alumno no se degradó (join/answer/SSE siguen ligeros).

## Higiene y abusos
- [ ] `sanitizeText` / `sanitizeQuiz` aplicados a entradas del docente.
- [ ] Idúplicados de preguntas rechazados.
- [ ] Respuestas correctas ocultas hasta `finished`.
- [ ] Rate limit en creación de sala y acciones sensibles.

## Descarga / instalación en dispositivo nuevo
- [ ] Instalar PWA y descargar HTML pasan por `authorizeInstall(scope)`.
- [ ] Con backend: endpoint `/api/teacher/install/grant` exige sesión docente, valida `deviceId`, aplica rate limit y audita permitido/denegado.
- [ ] El grant es público y firmado (`nonce`, `deviceId`, `scope`, `exp`); no incluye secretos ni credenciales.
- [ ] El HTML/PWA generado no contiene `TEACHER_SESSION_SECRET`, correos ni contraseñas.
- [ ] Sin backend, el gate local avisa explícitamente que no hay autorización server-side.

## Cuenta maestra y subcuentas
- [ ] `TEACHERS_JSON` define al menos un `role: "master"`.
- [ ] Solo endpoints con `requireMaster` crean/listan/activan/desactivan subcuentas y regeneran códigos.
- [ ] Un docente normal que intente administrar subcuentas recibe `403`.
- [ ] Al desactivar o eliminar una subcuenta se revocan sus sesiones (`jti`) y se bloquea su login.
- [ ] Eliminar subcuenta requiere confirmación en la UI y `DELETE /api/teacher/subaccounts/:id` con `requireMaster`.
- [ ] El login de una subcuenta exige `subaccountCode`; sin código o con código erróneo devuelve `403`.
- [ ] La cuenta maestra puede entrar sin código de subcuenta.
- [ ] Las contraseñas de subcuentas se hashean con PBKDF2; el cliente nunca ve `hash`/`salt`.
- [ ] La UI de “Subcuentas” solo aparece para la cuenta maestra.

## Auditoría y verificación
- [ ] Eventos con `at`, `teacherId`, `roomId`, `action`, `result`.
- [ ] Cadena `hash`/`prevHash` verificable.
- [ ] `npm run lint` y `node --import tsx --test tests/*.test.ts` en verde.
- [ ] Sin secretos en el repo; `.env.example` documentado.
- [ ] Limitación del modo estático documentada en `SECURITY_TEACHER.md`.

## Uso de la skill
- `SKILL.md` describe políticas y activación; este archivo es el gate previo a merge/deploy.
- `verify.mjs` ejecuta las comprobaciones automáticas disponibles.
