import test from 'node:test';
import assert from 'node:assert/strict';
import express, { type Request, type Response } from 'express';
import type { Server } from 'node:http';
import { hashPassword, newSalt } from '../src/utils/teacherSecurity';

process.env.NODE_ENV = 'test';
const secret = 'integration-secret';
const salt = newSalt();
const hash = await hashPassword('ClaveDocente123', salt);
const otherSalt = newSalt();
const otherHash = await hashPassword('OtraClave123', otherSalt);
process.env.TEACHER_SESSION_SECRET = secret;
process.env.TEACHERS_JSON = JSON.stringify([
  { id: 'docente-1', email: 'docente@cea.edu.co', salt, hash, roomIds: ['room-a'], role: 'master' },
  { id: 'docente-2', email: 'otro@cea.edu.co', salt: otherSalt, hash: otherHash, roomIds: ['room-b'], role: 'teacher' },
]);

const { createTeacherRouter, finalizeTeacherInit, requireGameControl } = await import('../server/teacherSecurity');
await finalizeTeacherInit();

const app = express();
app.use(express.json());
app.use('/api/teacher', createTeacherRouter());
app.post('/api/game/stage/mock', requireGameControl, (_req: Request, res: Response) => res.json({ ok: true }));
const server: Server = await new Promise((resolve) => {
  const s = app.listen(0, () => resolve(s));
});
const address = server.address();
const base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;

async function call(path: string, options: RequestInit = {}) {
  const res = await fetch(`${base}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body, retryAfter: res.headers.get('retry-after') };
}

await test('login: credenciales inválidas 401 y correctas 200 con token firmado', async () => {
  const bad = await call('/api/teacher/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'docente@cea.edu.co', password: 'incorrecta' }),
  });
  assert.equal(bad.status, 401);

  const ok = await call('/api/teacher/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'DOCENTE@cea.edu.co', password: 'ClaveDocente123' }),
  });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.token);
  assert.equal(ok.body.claims.role, 'master');
});

await test('RBAC: sin token 401; token de otro docente no puede usar la sala 403', async () => {
  const noToken = await call('/api/teacher/me');
  assert.equal(noToken.status, 401);

  const login = await call('/api/teacher/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'docente@cea.edu.co', password: 'ClaveDocente123' }),
  });
  const auth = { Authorization: `Bearer ${login.body.token}` };

  const room = await call('/api/teacher/rooms', {
    method: 'POST', headers: auth, body: JSON.stringify({ title: 'Sala A' }),
  });
  assert.equal(room.status, 201);
  assert.match(room.body.room.pin, /^\d{6}$/);

  const mine = await call(`/api/teacher/rooms/${room.body.room.roomId}`, { headers: auth });
  assert.equal(mine.status, 200);

  const other = await call('/api/teacher/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'otro@cea.edu.co', password: 'OtraClave123' }),
  });
  const denied = await call(`/api/teacher/rooms/${room.body.room.roomId}`, {
    headers: { Authorization: `Bearer ${other.body.token}` },
  });
  assert.equal(denied.status, 403);

  const controlDenied = await call('/api/game/stage/mock', {
    method: 'POST',
    headers: { Authorization: `Bearer ${other.body.token}` },
    body: JSON.stringify({ roomId: room.body.room.roomId }),
  });
  assert.equal(controlDenied.status, 403);
});

await test('máquina de estados: transición inválida 409', async () => {
  const login = await call('/api/teacher/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'docente@cea.edu.co', password: 'ClaveDocente123' }),
  });
  const auth = { Authorization: `Bearer ${login.body.token}` };
  const room = await call('/api/teacher/rooms', {
    method: 'POST', headers: auth, body: JSON.stringify({ title: 'Sala B' }),
  });
  const invalid = await call(`/api/teacher/rooms/${room.body.room.roomId}/state`, {
    method: 'POST', headers: auth, body: JSON.stringify({ state: 'paused' }),
  });
  assert.equal(invalid.status, 409);
});

await test('rate limit: tras 5 fallos devuelve 429 con Retry-After', async () => {
  for (let i = 0; i < 5; i++) {
    await call('/api/teacher/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'bloqueado@cea.edu.co', password: 'mala' }),
    });
  }
  const blocked = await call('/api/teacher/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'bloqueado@cea.edu.co', password: 'mala' }),
  });
  assert.equal(blocked.status, 429);
  assert.ok(blocked.retryAfter);
});

await test('auditoría: entradas con resultado y cadena verificable', async () => {
  const login = await call('/api/teacher/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'docente@cea.edu.co', password: 'ClaveDocente123' }),
  });
  const auth = { Authorization: `Bearer ${login.body.token}` };
  const room = await call('/api/teacher/rooms', {
    method: 'POST', headers: auth, body: JSON.stringify({ title: 'Sala C' }),
  });
  const audit = await call(`/api/teacher/rooms/${room.body.room.roomId}/audit`, { headers: auth });
  assert.equal(audit.status, 200);
  assert.equal(audit.body.chainValid, true);
  assert.ok(audit.body.entries.some((e: { result: string }) => e.result === 'permitido'));
  assert.ok(audit.body.entries.some((e: { action: string }) => e.action === 'login'));
});

await test('instalación en dispositivo nuevo: 401 sin sesión, 400 dispositivo inválido y grant firmado', async () => {
  const noAuth = await call('/api/teacher/install/grant', {
    method: 'POST', body: JSON.stringify({ scope: 'pwa', deviceId: 'device-12345678' }),
  });
  assert.equal(noAuth.status, 401);

  const login = await call('/api/teacher/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'docente@cea.edu.co', password: 'ClaveDocente123' }),
  });
  const auth = { Authorization: `Bearer ${login.body.token}` };

  const badDevice = await call('/api/teacher/install/grant', {
    method: 'POST', headers: auth, body: JSON.stringify({ scope: 'pwa', deviceId: 'x' }),
  });
  assert.equal(badDevice.status, 400);

  const ok = await call('/api/teacher/install/grant', {
    method: 'POST', headers: auth, body: JSON.stringify({ scope: 'html', deviceId: 'device-12345678' }),
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.grant.scope, 'html');
  assert.equal(ok.body.grant.deviceId, 'device-12345678');
  const { verifyPayload } = await import('../src/utils/teacherSecurity');
  const decoded = await verifyPayload<{ nonce: string }>(ok.body.token, secret);
  assert.equal(decoded?.nonce, ok.body.grant.nonce);
});

await test('auditoría registra instalaciones permitidas y denegadas', async () => {
  const login = await call('/api/teacher/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'docente@cea.edu.co', password: 'ClaveDocente123' }),
  });
  const auth = { Authorization: `Bearer ${login.body.token}` };
  const room = await call('/api/teacher/rooms', {
    method: 'POST', headers: auth, body: JSON.stringify({ title: 'Sala D' }),
  });
  const audit = await call(`/api/teacher/rooms/${room.body.room.roomId}/audit`, { headers: auth });
  const installEvents = audit.body.entries.filter((e: { action: string }) => e.action.startsWith('install.'));
  assert.ok(installEvents.some((e: { result: string }) => e.result === 'permitido'));
  assert.ok(installEvents.some((e: { result: string }) => e.result === 'denegado'));
});

await test('subcuentas: la maestra crea, activa/desactiva y un docente normal no puede administrarlas', async () => {
  const master = await call('/api/teacher/login', {
    method: 'POST', body: JSON.stringify({ email: 'docente@cea.edu.co', password: 'ClaveDocente123' }),
  });
  const masterAuth = { Authorization: `Bearer ${master.body.token}` };
  const normal = await call('/api/teacher/login', {
    method: 'POST', body: JSON.stringify({ email: 'otro@cea.edu.co', password: 'OtraClave123' }),
  });
  const normalAuth = { Authorization: `Bearer ${normal.body.token}` };

  const denied = await call('/api/teacher/subaccounts', { headers: normalAuth });
  assert.equal(denied.status, 403);

  const created = await call('/api/teacher/subaccounts', {
    method: 'POST', headers: masterAuth,
    body: JSON.stringify({ label: 'Instructor Norte', email: 'sub1@cea.edu.co', password: 'ClaveSub123', deviceLimit: 2 }),
  });
  assert.equal(created.status, 201);
  assert.match(created.body.subaccount.code, /^SUB-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal(created.body.subaccount.status, 'active');
  const subId = created.body.subaccount.id;
  const subCode = created.body.subaccount.code;

  const listed = await call('/api/teacher/subaccounts', { headers: masterAuth });
  assert.equal(listed.status, 200);
  assert.ok(listed.body.subaccounts.some((s: { id: string }) => s.id === subId));

  const missingCode = await call('/api/teacher/login', {
    method: 'POST', body: JSON.stringify({ email: 'sub1@cea.edu.co', password: 'ClaveSub123' }),
  });
  assert.equal(missingCode.status, 403);
  assert.equal(missingCode.body.error, 'subaccount_code_required');

  const wrongCode = await call('/api/teacher/login', {
    method: 'POST', body: JSON.stringify({ email: 'sub1@cea.edu.co', password: 'ClaveSub123', subaccountCode: 'SUB-0000-0000' }),
  });
  assert.equal(wrongCode.status, 403);
  assert.equal(wrongCode.body.error, 'invalid_subaccount_code');

  const subLogin = await call('/api/teacher/login', {
    method: 'POST', body: JSON.stringify({ email: 'sub1@cea.edu.co', password: 'ClaveSub123', subaccountCode: subCode }),
  });
  assert.equal(subLogin.status, 200);
  assert.equal(subLogin.body.claims.role, 'teacher');

  const deactivated = await call(`/api/teacher/subaccounts/${subId}/deactivate`, { method: 'POST', headers: masterAuth });
  assert.equal(deactivated.status, 200);
  assert.equal(deactivated.body.subaccount.status, 'inactive');

  const blockedLogin = await call('/api/teacher/login', {
    method: 'POST', body: JSON.stringify({ email: 'sub1@cea.edu.co', password: 'ClaveSub123', subaccountCode: subCode }),
  });
  assert.equal(blockedLogin.status, 403);

  const oldToken = await call('/api/teacher/me', { headers: { Authorization: `Bearer ${subLogin.body.token}` } });
  assert.equal(oldToken.status, 401);

  const notOwner = await call(`/api/teacher/subaccounts/${subId}/activate`, { method: 'POST', headers: normalAuth });
  assert.equal(notOwner.status, 403);

  const activated = await call(`/api/teacher/subaccounts/${subId}/activate`, { method: 'POST', headers: masterAuth });
  assert.equal(activated.status, 200);
  const loginAgain = await call('/api/teacher/login', {
    method: 'POST', body: JSON.stringify({ email: 'sub1@cea.edu.co', password: 'ClaveSub123', subaccountCode: subCode }),
  });
  assert.equal(loginAgain.status, 200);

  const beforeCode = activated.body.subaccount.code;
  const regenerated = await call(`/api/teacher/subaccounts/${subId}/code`, { method: 'POST', headers: masterAuth });
  assert.equal(regenerated.status, 200);
  assert.notEqual(regenerated.body.subaccount.code, beforeCode);

  const deleted = await call(`/api/teacher/subaccounts/${subId}`, { method: 'DELETE', headers: masterAuth });
  assert.equal(deleted.status, 200);
  const afterDelete = await call('/api/teacher/subaccounts', { headers: masterAuth });
  assert.ok(!afterDelete.body.subaccounts.some((s: { id: string }) => s.id === subId));
  const deletedLogin = await call('/api/teacher/login', {
    method: 'POST', body: JSON.stringify({ email: 'sub1@cea.edu.co', password: 'ClaveSub123' }),
  });
  assert.equal(deletedLogin.status, 401);

  const nonMasterDelete = await call(`/api/teacher/subaccounts/${subId}`, { method: 'DELETE', headers: normalAuth });
  assert.equal(nonMasterDelete.status, 403);
});

await new Promise<void>((resolve) => server.close(() => resolve()));
