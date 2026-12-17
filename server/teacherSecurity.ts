// Seguridad del rol docente en el servidor Express.
// Nunca se confía en el frontend: todas las acciones sensibles pasan por aquí.
import { Router, type Request, type Response, type NextFunction } from 'express';
import fs from 'fs';
import path from 'path';
import {
  canTransition,
  createInstallGrant,
  generateRoomPin,
  hashPassword,
  newSalt,
  signPayload,
  passwordMatches,
  RateLimiter,
  sanitizeQuiz,
  sealAudit,
  signTeacherToken,
  verifyAuditChain,
  verifyTeacherToken,
  type AuditRecord,
  type RoomState,
  type TeacherClaims,
  type TeacherRole,
} from '../src/utils/teacherSecurity.ts';

interface TeacherConfig {
  id: string;
  email: string;
  salt: string;
  hash: string;
  roomIds: string[];
  role?: TeacherRole;
}

interface Subaccount {
  id: string;
  code: string;
  masterId: string;
  label: string;
  status: 'active' | 'inactive';
  deviceLimit: number;
  roomIds: string[];
  createdAt: number;
}

interface TeacherRoom {
  roomId: string;
  pin: string;
  hostId: string;
  state: RoomState;
  title: string;
  questionCount: number;
  createdAt: number;
}

const AUDIT_LIMIT = 2000;

function loadTeachers(): TeacherConfig[] {
  const raw = process.env.TEACHERS_JSON;
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const list: TeacherConfig[] = parsed.filter(
          (t): t is TeacherConfig =>
            t && typeof t.id === 'string' && typeof t.email === 'string' &&
            typeof t.salt === 'string' && typeof t.hash === 'string' && Array.isArray(t.roomIds)
        ).map((t) => ({
          ...t,
          email: t.email.toLowerCase(),
          role: t.role === 'master' ? 'master' : 'teacher',
        }));
        if (list.length > 0 && !list.some((t) => t.role === 'master')) {
          list[0].role = 'master';
          console.warn('No se definió role=master en TEACHERS_JSON; se usa la primera cuenta como maestra.');
        }
        return list;
      }
    } catch {
      console.warn('TEACHERS_JSON no es JSON válido; se ignoran las cuentas docentes.');
    }
  }

  // Desarrollo local únicamente: credenciales vía entorno, nunca hardcodeadas.
  if (process.env.NODE_ENV !== 'production' && process.env.DEV_TEACHER_EMAIL && process.env.DEV_TEACHER_PASSWORD) {
    return [{
      id: 'dev-teacher',
      email: process.env.DEV_TEACHER_EMAIL.toLowerCase(),
      salt: newSalt(),
      hash: '', // se calcula de forma diferida en initTeacherSecurity()
      roomIds: ['*'],
      role: 'master',
    }];
  }
  return [];
}

const teachers: TeacherConfig[] = loadTeachers();
const configuredSecret = process.env.TEACHER_SESSION_SECRET;
const sessionSecret = configuredSecret || (process.env.NODE_ENV === 'production' ? '' : crypto.randomUUID());
const revokedJti = new Set<string>();
const loginLimiter = new RateLimiter(5, 10 * 60 * 1000);
const actionLimiter = new RateLimiter(30, 60 * 1000);
const installLimiter = new RateLimiter(10, 60 * 1000);
const auditLog: AuditRecord[] = [];
export const teacherRooms = new Map<string, TeacherRoom>();
const subaccounts = new Map<string, Subaccount>();
const sessionJtiByTeacher = new Map<string, Set<string>>();

// Persistencia de subcuentas en disco (sobrevive reinicios del servidor / recargas).
const SUBACCOUNTS_FILE = process.env.SUBACCOUNTS_FILE || path.join(process.cwd(), 'data', 'subaccounts.json');

function loadSubaccounts(): void {
  // En Vercel el filesystem es efímero: SUBACCOUNTS_JSON es la fuente durable.
  try {
    const rawEnv = process.env.SUBACCOUNTS_JSON;
    if (rawEnv) {
      const parsed = JSON.parse(rawEnv);
      const list = Array.isArray(parsed) ? parsed : [];
      subaccounts.clear();
      for (const s of list) subaccounts.set(s.id, s);
    }
  } catch (err) {
    console.warn('[teacherSecurity] SUBACCOUNTS_JSON inválido:', (err as Error).message);
  }
  // En servidor local, el archivo sobrepone/agrega estados recientes.
  try {
    if (fs.existsSync(SUBACCOUNTS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SUBACCOUNTS_FILE, 'utf8'));
      const list = Array.isArray(parsed) ? parsed : [];
      for (const s of list) subaccounts.set(s.id, s);
    }
  } catch (err) {
    console.warn('[teacherSecurity] no se pudo cargar subcuentas desde disco:', (err as Error).message);
  }
}

function saveSubaccounts(): void {
  try {
    fs.mkdirSync(path.dirname(SUBACCOUNTS_FILE), { recursive: true });
    fs.writeFileSync(SUBACCOUNTS_FILE, JSON.stringify(Array.from(subaccounts.values()), null, 2));
  } catch (err) {
    console.warn('[teacherSecurity] no se pudo persistir subcuentas:', (err as Error).message);
  }
}

loadSubaccounts();

async function initTeacherSecurity() {
  for (const teacher of teachers) {
    if (!teacher.hash && process.env.DEV_TEACHER_PASSWORD) {
      const { hashPassword } = await import('../src/utils/teacherSecurity.ts');
      teacher.hash = await hashPassword(process.env.DEV_TEACHER_PASSWORD, teacher.salt);
    }
  }
  if (!sessionSecret) {
    console.warn('TEACHER_SESSION_SECRET no configurado: el login docente está deshabilitado en producción.');
  }
}

async function appendAudit(
  teacherId: string,
  roomId: string,
  action: string,
  result: 'permitido' | 'denegado',
  detail: string
) {
  const prev = auditLog[auditLog.length - 1]?.hash || null;
  const entry = await sealAudit(
    { at: Date.now(), teacherId, roomId, action, result, detail },
    prev
  );
  auditLog.push(entry);
  if (auditLog.length > AUDIT_LIMIT) auditLog.shift();
}

function bearer(req: Request): string {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

export async function requireTeacher(req: Request, res: Response, next: NextFunction) {
  const token = bearer(req);
  const claims = token && sessionSecret ? await verifyTeacherToken(token, sessionSecret) : null;
  if (!claims || revokedJti.has(claims.jti)) {
    await appendAudit(claims?.sub || 'anónimo', '—', 'acceso.denegado', 'denegado', req.path);
    res.status(401).json({ error: 'not_authenticated' });
    return;
  }
  (req as Request & { teacher?: TeacherClaims }).teacher = claims;
  next();
}

export async function requireMaster(req: Request, res: Response, next: NextFunction) {
  const claims = (req as Request & { teacher?: TeacherClaims }).teacher;
  if (!claims || claims.role !== 'master') {
    await appendAudit(claims?.sub || 'anónimo', '—', 'master.access', 'denegado', req.path);
    res.status(403).json({ error: 'master_required' });
    return;
  }
  next();
}

export async function requireRoomOwnership(req: Request, res: Response, next: NextFunction) {
  const claims = (req as Request & { teacher?: TeacherClaims }).teacher;
  let roomId = String(req.params.roomId || req.body?.roomId || '');
  if (!roomId && typeof req.body?.pin === 'string') {
    roomId = Array.from(teacherRooms.values()).find((r) => r.pin === req.body.pin)?.roomId || '';
  }
  const owned =
    Boolean(claims) &&
    (claims!.roomIds.includes(roomId) ||
      claims!.roomIds.includes('*') ||
      teacherRooms.get(roomId)?.hostId === claims!.sub);
  if (!claims || !roomId || !owned) {
    await appendAudit(claims?.sub || 'anónimo', roomId || '—', 'recurso.denegado', 'denegado', req.path);
    res.status(403).json({ error: 'not_owner' });
    return;
  }
  (req as Request & { roomId?: string }).roomId = roomId;
  next();
}

// Middleware para las rutas de control del juego (no toca join/answer/SSE de alumnos).
export const requireGameControl = [requireTeacher, requireRoomOwnership];

export function createTeacherRouter(): Router {
  const router = Router();

  router.post('/login', async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const subCode = typeof req.body?.subaccountCode === 'string' ? req.body.subaccountCode.trim().toUpperCase() : '';
    const key = `${req.ip}:${email}`;
    const throttle = loginLimiter.check(key);
    if (!throttle.allowed) {
      res.setHeader('Retry-After', String(throttle.retryAfter));
      await appendAudit('anónimo', '—', 'login.rate_limited', 'denegado', email);
      res.status(429).json({ error: 'rate_limited', retryAfter: throttle.retryAfter });
      return;
    }
    const teacher = teachers.find((t) => t.email === email);
    const valid = teacher ? await passwordMatches(password, teacher.salt, teacher.hash) : false;
    const sub = teacher ? Array.from(subaccounts.values()).find((s) => s.id === teacher.id) : undefined;
    if (!teacher || !sessionSecret || !valid) {
      await appendAudit(teacher?.id || 'anónimo', '—', 'login', 'denegado', email);
      res.status(401).json({ error: 'invalid_credentials' });
      return;
    }
    if (sub?.status === 'inactive') {
      await appendAudit(teacher.id, '—', 'login', 'denegado', 'subaccount_inactive');
      res.status(403).json({ error: 'subaccount_inactive' });
      return;
    }
    // Las subcuentas solo pueden entrar si la cuenta maestra compartió su código.
    if (sub) {
      if (!subCode) {
        await appendAudit(teacher.id, '—', 'login', 'denegado', 'subaccount_code_required');
        res.status(403).json({ error: 'subaccount_code_required' });
        return;
      }
      if (subCode !== sub.code) {
        await appendAudit(teacher.id, '—', 'login', 'denegado', 'invalid_subaccount_code');
        res.status(403).json({ error: 'invalid_subaccount_code' });
        return;
      }
    }
    loginLimiter.reset(key);
    const now = Date.now();
    const claims: TeacherClaims = {
      sub: teacher.id,
      email: teacher.email,
      role: teacher.role === 'master' ? 'master' : 'teacher',
      roomIds: teacher.roomIds,
      iat: now,
      exp: now + 8 * 60 * 60 * 1000,
      jti: crypto.randomUUID(),
    };
    const token = await signTeacherToken(claims, sessionSecret);
    const jtis = sessionJtiByTeacher.get(claims.sub) || new Set<string>();
    jtis.add(claims.jti);
    sessionJtiByTeacher.set(claims.sub, jtis);
    await appendAudit(teacher.id, '—', 'login', 'permitido', claims.jti);
    res.json({ token, claims });
  });

  router.post('/logout', requireTeacher, async (req, res) => {
    const claims = (req as Request & { teacher?: TeacherClaims }).teacher!;
    revokedJti.add(claims.jti);
    await appendAudit(claims.sub, '—', 'logout', 'permitido', claims.jti);
    res.json({ success: true });
  });

  router.get('/me', requireTeacher, (req, res) => {
    res.json({ teacher: (req as Request & { teacher?: TeacherClaims }).teacher });
  });

  // --- Cuenta maestra → subcuentas ---
  const publicSub = (s: Subaccount) => ({
    id: s.id, code: s.code, label: s.label, status: s.status,
    deviceLimit: s.deviceLimit, roomIds: s.roomIds, createdAt: s.createdAt,
  });

  router.get('/subaccounts', requireTeacher, requireMaster, (req, res) => {
    const claims = (req as Request & { teacher?: TeacherClaims }).teacher!;
    const list = Array.from(subaccounts.values())
      .filter((s) => s.masterId === claims.sub)
      .map(publicSub);
    res.json({ subaccounts: list });
  });

  router.post('/subaccounts', requireTeacher, requireMaster, async (req, res) => {
    const claims = (req as Request & { teacher?: TeacherClaims }).teacher!;
    const label = typeof req.body?.label === 'string' ? req.body.label.trim().slice(0, 80) : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const deviceLimit = Math.min(5, Math.max(1, Number(req.body?.deviceLimit) || 1));
    const roomIds = Array.isArray(req.body?.roomIds)
      ? req.body.roomIds.filter((r: unknown) => typeof r === 'string').slice(0, 50)
      : [];

    if (!label || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8) {
      await appendAudit(claims.sub, '—', 'subaccount.create', 'denegado', 'datos_invalidos');
      res.status(400).json({ error: 'datos_invalidos' });
      return;
    }
    if (teachers.some((t) => t.email === email)) {
      await appendAudit(claims.sub, '—', 'subaccount.create', 'denegado', 'email_duplicado');
      res.status(409).json({ error: 'email_duplicado' });
      return;
    }
    const throttle = actionLimiter.check(`${claims.sub}:create-subaccount`);
    if (!throttle.allowed) {
      res.setHeader('Retry-After', String(throttle.retryAfter));
      await appendAudit(claims.sub, '—', 'subaccount.create', 'denegado', 'rate_limited');
      res.status(429).json({ error: 'rate_limited' });
      return;
    }

    const id = `sub-${crypto.randomUUID()}`;
    const code = `SUB-${crypto.randomUUID().replace(/-/g, '').slice(0, 4).toUpperCase()}-${crypto.randomUUID().replace(/-/g, '').slice(0, 4).toUpperCase()}`;
    const salt = newSalt();
    const hash = await hashPassword(password, salt);
    teachers.push({ id, email, salt, hash, roomIds, role: 'teacher' });
    const sub: Subaccount = {
      id, code, masterId: claims.sub, label, status: 'active', deviceLimit, roomIds, createdAt: Date.now(),
    };
    subaccounts.set(id, sub);
    saveSubaccounts();
    await appendAudit(claims.sub, id, 'subaccount.create', 'permitido', `${code} · ${email}`);
    res.status(201).json({ subaccount: publicSub(sub) });
  });

  function findOwnedSub(req: Request, res: Response): Subaccount | null {
    const claims = (req as Request & { teacher?: TeacherClaims }).teacher!;
    const sub = subaccounts.get(req.params.id);
    if (!sub || sub.masterId !== claims.sub) {
      void appendAudit(claims.sub, req.params.id || '—', 'subaccount.access', 'denegado', 'not_owner');
      res.status(403).json({ error: 'not_owner' });
      return null;
    }
    return sub;
  }

  router.post('/subaccounts/:id/deactivate', requireTeacher, requireMaster, async (req, res) => {
    const sub = findOwnedSub(req, res);
    if (!sub) return;
    sub.status = 'inactive';
    const jtis = sessionJtiByTeacher.get(sub.id);
    if (jtis) {
      jtis.forEach((jti) => revokedJti.add(jti));
      sessionJtiByTeacher.delete(sub.id);
    }
    saveSubaccounts();
    await appendAudit((req as Request & { teacher?: TeacherClaims }).teacher!.sub, sub.id, 'subaccount.deactivate', 'permitido', sub.code);
    res.json({ subaccount: publicSub(sub) });
  });

  router.post('/subaccounts/:id/activate', requireTeacher, requireMaster, async (req, res) => {
    const sub = findOwnedSub(req, res);
    if (!sub) return;
    sub.status = 'active';
    saveSubaccounts();
    await appendAudit((req as Request & { teacher?: TeacherClaims }).teacher!.sub, sub.id, 'subaccount.activate', 'permitido', sub.code);
    res.json({ subaccount: publicSub(sub) });
  });

  router.post('/subaccounts/:id/code', requireTeacher, requireMaster, async (req, res) => {
    const sub = findOwnedSub(req, res);
    if (!sub) return;
    sub.code = `SUB-${crypto.randomUUID().replace(/-/g, '').slice(0, 4).toUpperCase()}-${crypto.randomUUID().replace(/-/g, '').slice(0, 4).toUpperCase()}`;
    saveSubaccounts();
    await appendAudit((req as Request & { teacher?: TeacherClaims }).teacher!.sub, sub.id, 'subaccount.code.regenerate', 'permitido', sub.code);
    res.json({ subaccount: publicSub(sub) });
  });

  router.delete('/subaccounts/:id', requireTeacher, requireMaster, async (req, res) => {
    const sub = findOwnedSub(req, res);
    if (!sub) return;
    const masterId = (req as Request & { teacher?: TeacherClaims }).teacher!.sub;
    // Revoca cualquier sesión vigente antes de borrar la cuenta.
    const jtis = sessionJtiByTeacher.get(sub.id);
    if (jtis) {
      jtis.forEach((jti) => revokedJti.add(jti));
      sessionJtiByTeacher.delete(sub.id);
    }
    const teacherIndex = teachers.findIndex((t) => t.id === sub.id);
    if (teacherIndex >= 0) teachers.splice(teacherIndex, 1);
    subaccounts.delete(sub.id);
    saveSubaccounts();
    await appendAudit(masterId, sub.id, 'subaccount.delete', 'permitido', sub.code);
    res.json({ success: true, id: sub.id });
  });

  // Autorización de instalación/descarga en un dispositivo nuevo.
  // Devuelve solo material público firmado: nunca secretos ni credenciales.
  router.post('/install/grant', requireTeacher, async (req, res) => {
    const claims = (req as Request & { teacher?: TeacherClaims }).teacher!;
    const scope = req.body?.scope === 'html' ? 'html' : 'pwa';
    const deviceId = typeof req.body?.deviceId === 'string' ? req.body.deviceId.trim() : '';
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(deviceId)) {
      await appendAudit(claims.sub, '—', `install.${scope}`, 'denegado', 'device_invalido');
      res.status(400).json({ error: 'device_invalido' });
      return;
    }
    const throttle = installLimiter.check(`${claims.sub}:${scope}`);
    if (!throttle.allowed) {
      res.setHeader('Retry-After', String(throttle.retryAfter));
      await appendAudit(claims.sub, '—', `install.${scope}`, 'denegado', 'rate_limited');
      res.status(429).json({ error: 'rate_limited', retryAfter: throttle.retryAfter });
      return;
    }
    if (!sessionSecret) {
      await appendAudit(claims.sub, '—', `install.${scope}`, 'denegado', 'sin_secreto');
      res.status(503).json({ error: 'install_unavailable' });
      return;
    }
    const grant = createInstallGrant(claims.sub, deviceId, scope);
    const token = await signPayload(grant, sessionSecret);
    await appendAudit(claims.sub, '—', `install.${scope}`, 'permitido', `${deviceId.slice(0, 10)} · ${grant.nonce}`);
    res.json({ grant, token });
  });

  router.post('/rooms', requireTeacher, async (req, res) => {
    const claims = (req as Request & { teacher?: TeacherClaims }).teacher!;
    const throttle = actionLimiter.check(`${claims.sub}:create-room`);
    if (!throttle.allowed) {
      res.setHeader('Retry-After', String(throttle.retryAfter));
      await appendAudit(claims.sub, '—', 'room.create', 'denegado', 'rate_limited');
      res.status(429).json({ error: 'rate_limited' });
      return;
    }
    const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 120) : 'Sala de evaluación';
    const roomId = crypto.randomUUID();
    const room: TeacherRoom = {
      roomId,
      pin: generateRoomPin(),
      hostId: claims.sub,
      state: 'lobby',
      title: title || 'Sala de evaluación',
      questionCount: 0,
      createdAt: Date.now(),
    };
    teacherRooms.set(roomId, room);
    await appendAudit(claims.sub, roomId, 'room.create', 'permitido', room.pin);
    res.status(201).json({ room });
  });

  router.get('/rooms/:roomId', requireTeacher, requireRoomOwnership, (req, res) => {
    const room = teacherRooms.get(req.params.roomId);
    if (!room) {
      res.status(404).json({ error: 'room_not_found' });
      return;
    }
    res.json({ room });
  });

  router.post('/rooms/:roomId/state', requireTeacher, requireRoomOwnership, async (req, res) => {
    const claims = (req as Request & { teacher?: TeacherClaims }).teacher!;
    const room = teacherRooms.get(req.params.roomId);
    const target = req.body?.state as RoomState;
    if (!room) {
      await appendAudit(claims.sub, req.params.roomId, 'room.state', 'denegado', 'room_not_found');
      res.status(404).json({ error: 'room_not_found' });
      return;
    }
    if (!canTransition(room.state, target)) {
      await appendAudit(claims.sub, room.roomId, 'room.state', 'denegado', `${room.state}->${target}`);
      res.status(409).json({ error: 'invalid_transition', from: room.state });
      return;
    }
    room.state = target;
    if (typeof req.body?.questionCount === 'number') room.questionCount = req.body.questionCount;
    await appendAudit(claims.sub, room.roomId, 'room.state', 'permitido', `${target}`);
    res.json({ room });
  });

  router.post('/rooms/:roomId/players/:playerId/expel', requireTeacher, requireRoomOwnership, async (req, res) => {
    const claims = (req as Request & { teacher?: TeacherClaims }).teacher!;
    await appendAudit(claims.sub, req.params.roomId, 'player.expel', 'permitido', req.params.playerId);
    res.json({ success: true, playerId: req.params.playerId });
  });

  router.put('/rooms/:roomId/quiz', requireTeacher, requireRoomOwnership, async (req, res) => {
    const claims = (req as Request & { teacher?: TeacherClaims }).teacher!;
    const checked = sanitizeQuiz(req.body?.quiz);
    if (!checked.ok) {
      await appendAudit(claims.sub, req.params.roomId, 'quiz.update', 'denegado', checked.error);
      res.status(400).json({ error: checked.error });
      return;
    }
    const room = teacherRooms.get(req.params.roomId);
    if (room) room.questionCount = checked.value.questions.length;
    await appendAudit(claims.sub, req.params.roomId, 'quiz.update', 'permitido', `${checked.value.questions.length} preguntas`);
    res.json({ success: true, questionCount: checked.value.questions.length });
  });

  router.get('/rooms/:roomId/results', requireTeacher, requireRoomOwnership, async (req, res) => {
    const claims = (req as Request & { teacher?: TeacherClaims }).teacher!;
    const room = teacherRooms.get(req.params.roomId);
    const hideAnswers = !room || room.state !== 'finished';
    await appendAudit(claims.sub, req.params.roomId, 'results.read', 'permitido', hideAnswers ? 'respuestas_ocultas' : 'completo');
    res.json({ room: room || null, correctAnswersVisible: !hideAnswers });
  });

  router.get('/rooms/:roomId/audit', requireTeacher, requireRoomOwnership, async (req, res) => {
    const claims = (req as Request & { teacher?: TeacherClaims }).teacher!;
    const entries = auditLog.filter((e) => e.roomId === req.params.roomId || e.teacherId === claims.sub).slice(-200);
    await appendAudit(claims.sub, req.params.roomId, 'audit.read', 'permitido', `${entries.length} entradas`);
    res.json({ entries, chainValid: await verifyAuditChain(auditLog) });
  });

  return router;
}

export async function finalizeTeacherInit() {
  await initTeacherSecurity();
}

export async function verifyTeacherQueryToken(token: string): Promise<TeacherClaims | null> {
  if (!token || !sessionSecret) return null;
  const claims = await verifyTeacherToken(token, sessionSecret);
  return claims && !revokedJti.has(claims.jti) ? claims : null;
}

export function teacherConfigured(): boolean {
  return teachers.length > 0 && Boolean(sessionSecret);
}

export async function auditGameAction(roomId: string, action: string, detail: string) {
  await appendAudit('sistema', roomId, action, 'permitido', detail);
}
