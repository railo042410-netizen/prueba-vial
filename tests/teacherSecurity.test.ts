import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canTransition,
  createInstallGrant,
  generateRoomPin,
  hashPassword,
  newSalt,
  passwordMatches,
  RateLimiter,
  sanitizeQuiz,
  sealAudit,
  signPayload,
  signTeacherToken,
  verifyPayload,
  verifyAuditChain,
  verifyTeacherToken,
  type TeacherClaims,
} from '../src/utils/teacherSecurity';

const secret = 'test-secret-only';

function claims(overrides: Partial<TeacherClaims> = {}): TeacherClaims {
  const now = Date.now();
  return {
    sub: 'teacher-1',
    email: 'docente@cea.edu.co',
    role: 'teacher',
    roomIds: ['room-1'],
    iat: now,
    exp: now + 3600000,
    jti: 'jti-1',
    ...overrides,
  };
}

test('PIN de sala: 6 dígitos, rango válido e impredecible por muestreo', () => {
  const pins = new Set<string>();
  for (let i = 0; i < 500; i++) {
    const pin = generateRoomPin();
    assert.match(pin, /^\d{6}$/);
    assert.ok(Number(pin) >= 100000 && Number(pin) <= 999999);
    pins.add(pin);
  }
  assert.ok(pins.size > 480, `esperada variedad, se generaron ${pins.size} únicos`);
});

test('token docente: firma válida, rechazo de manipulación y expiración', async () => {
  const token = await signTeacherToken(claims(), secret);
  const verified = await verifyTeacherToken(token, secret);
  assert.ok(verified);
  assert.equal(verified.sub, 'teacher-1');

  const tampered = `${token.slice(0, -2)}xx`;
  assert.equal(await verifyTeacherToken(tampered, secret), null);
  assert.equal(await verifyTeacherToken(token, 'otro-secreto'), null);

  const expired = await signTeacherToken(claims({ exp: Date.now() - 1000 }), secret);
  assert.equal(await verifyTeacherToken(expired, secret), null);

  const student = await signTeacherToken(claims({ role: 'student' as TeacherClaims['role'] }), secret);
  assert.equal(await verifyTeacherToken(student, secret), null);
});

test('transiciones de estado: solo las permitidas', () => {
  assert.equal(canTransition('lobby', 'active'), true);
  assert.equal(canTransition('active', 'paused'), true);
  assert.equal(canTransition('paused', 'active'), true);
  assert.equal(canTransition('active', 'finished'), true);
  assert.equal(canTransition('finished', 'active'), false);
  assert.equal(canTransition('lobby', 'paused'), false);
});

test('sanitización de quiz: acepta válido y bloquea duplicados/opciones malas', () => {
  const valid = {
    title: '  Evaluación  vial  ',
    questions: [
      { id: 'q1', text: '¿Norma?', options: ['a', 'b', 'c', 'd'], correctIndex: 2 },
    ],
  };
  const result = sanitizeQuiz(valid);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.title, 'Evaluación vial');
    assert.equal(result.value.questions[0].correctIndex, 2);
  }

  const duplicate = {
    title: 'Quiz',
    questions: [
      { id: 'q1', text: 'a', options: ['a', 'b', 'c', 'd'], correctIndex: 0 },
      { id: 'q1', text: 'b', options: ['a', 'b', 'c', 'd'], correctIndex: 1 },
    ],
  };
  const bad = sanitizeQuiz(duplicate);
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.equal(bad.error, 'pregunta_duplicada_o_invalida');

  const badOptions = sanitizeQuiz({ title: 'Quiz', questions: [{ id: 'q1', text: 'a', options: ['a'], correctIndex: 0 }] });
  assert.equal(badOptions.ok, false);
  assert.equal(sanitizeQuiz({ title: '   ' }).ok, false);
});

test('rate limiter: bloquea tras el límite y devuelve Retry-After', () => {
  const limiter = new RateLimiter(3, 60000);
  assert.equal(limiter.check('docente:login').allowed, true);
  assert.equal(limiter.check('docente:login').allowed, true);
  assert.equal(limiter.check('docente:login').allowed, true);
  const blocked = limiter.check('docente:login');
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfter > 0);
  assert.equal(limiter.check('otro:login').allowed, true);
});

test('auditoría: cadena válida y detección de manipulación', async () => {
  const first = await sealAudit(
    { at: 1000, teacherId: 't1', roomId: 'r1', action: 'login', result: 'permitido', detail: 'ok' },
    null
  );
  const second = await sealAudit(
    { at: 2000, teacherId: 't1', roomId: 'r1', action: 'room.create', result: 'permitido', detail: 'pin' },
    first.hash || null
  );
  assert.equal(await verifyAuditChain([first, second]), true);
  assert.equal(await verifyAuditChain([first, { ...second, detail: 'alterado' }]), false);
});

test('grant de instalación: payload público firmado, expiración por alcance y sin secretos', async () => {
  const now = Date.now();
  const pwa = createInstallGrant('docente-1', 'device-12345678', 'pwa', now);
  const html = createInstallGrant('docente-1', 'device-12345678', 'html', now);
  assert.equal(pwa.scope, 'pwa');
  assert.equal(html.scope, 'html');
  assert.ok(html.exp - now > pwa.exp - now);
  const token = await signPayload(html, secret);
  const decoded = await verifyPayload<typeof html>(token, secret);
  assert.equal(decoded?.teacherId, 'docente-1');
  assert.equal(decoded?.deviceId, 'device-12345678');
  assert.equal(await verifyPayload(token, 'otro-secreto'), null);
  assert.ok(!JSON.stringify(html).includes('password'));
  assert.ok(!JSON.stringify(html).includes('secret'));
});

test('contraseña: hash con salt y comparación robusta', async () => {
  const salt = newSalt();
  const hash = await hashPassword('ClaveSegura123', salt);
  assert.equal(await passwordMatches('ClaveSegura123', salt, hash), true);
  assert.equal(await passwordMatches('clave-incorrecta', salt, hash), false);
  assert.notEqual(hash, await hashPassword('ClaveSegura123', newSalt()));
});
