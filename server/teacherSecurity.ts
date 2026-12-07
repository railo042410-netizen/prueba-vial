// Seguridad del rol docente en el servidor Express.
// Nunca se confía en el frontend: todas las acciones sensibles pasan por aquí.
import { Router, type Request, type Response, type NextFunction } from 'express';
import {
  canTransition,
  createInstallGrant,
  generateRoomPin,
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
} from '../src/utils/teacherSecurity';

interface TeacherConfig {
  id: string;
  email: string;
  salt: string;
  hash: string;
  roomIds: string[];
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
        return parsed.filter(
          (t): t is TeacherConfig =>
            t && typeof t.id === 'string' && typeof t.email === 'string' &&
            typeof t.salt === 'string' && typeof t.hash === 'string' && Array.isArray(t.roomIds)
        );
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

async function initTeacherSecurity() {
  for (const teacher of teachers) {
    if (!teacher.hash && process.env.DEV_TEACHER_PASSWORD) {
      const { hashPassword } = await import('../src/utils/teacherSecurity');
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
    if (!teacher || !sessionSecret || !valid) {
      await appendAudit(teacher?.id || 'anónimo', '—', 'login', 'denegado', email);
      res.status(401).json({ error: 'invalid_credentials' });
      return;
    }
    loginLimiter.reset(key);
    const now = Date.now();
    const claims: TeacherClaims = {
      sub: teacher.id,
      email: teacher.email,
      role: 'teacher',
      roomIds: teacher.roomIds,
      iat: now,
      exp: now + 8 * 60 * 60 * 1000,
      jti: crypto.randomUUID(),
    };
    const token = await signTeacherToken(claims, sessionSecret);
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
