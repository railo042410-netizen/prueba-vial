// Estado de juego persistente en Supabase Storage (sin dependencias externas).
// Reemplaza a ntfy como transporte authoritative entre el proyector y los alumnos.
const MAX_EVENTS = 120;
const BUCKET = 'vial_game';

function getPin(req: any): string {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    return (url.searchParams.get('pin') || '').trim();
  } catch {
    return '';
  }
}

function credentials() {
  const url = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '';
  return { url, key, headers: { apikey: key, Authorization: `Bearer ${key}` } };
}

async function readState(pin: string) {
  const { url, headers } = credentials();
  try {
    const res = await fetch(`${url}/storage/v1/object/${BUCKET}/${pin}.json`, { headers, cache: 'no-store' });
    if (!res.ok) return { events: [] as Array<{ id: string; msg: any }>, updatedAt: 0 };
    const data = await res.json();
    return { events: Array.isArray(data?.events) ? data.events : [], updatedAt: data?.updatedAt || 0 };
  } catch {
    return { events: [] as Array<{ id: string; msg: any }>, updatedAt: 0 };
  }
}

async function writeState(pin: string, state: { events: Array<{ id: string; msg: any }>; updatedAt: number }): Promise<boolean> {
  const { url, key } = credentials();
  try {
    const res = await fetch(`${url}/storage/v1/object/${BUCKET}/${pin}.json`, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'x-upsert': 'true',
      },
      body: JSON.stringify(state),
    });
    return res.ok;
  } catch {
    return false;
  }
}

const ALLOWED = new Set([
  'HOST_HELLO', 'STUDENT_JOIN', 'PLAYER_STATE', 'STUDENT_LEAVE',
  'STUDENT_ANSWER', 'GAME_STAGE_CHANGE', 'QUESTION_START',
  'QUESTION_TIME_UP', 'GAME_OVER',
]);

export default async function handler(req: any, res: any): Promise<void> {
  const pin = getPin(req);
  if (!/^\d{6}$/.test(pin)) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'Invalid PIN' }));
    return;
  }
  if (!credentials().url || !credentials().key) {
    res.statusCode = 503;
    res.end(JSON.stringify({ error: 'Storage not configured' }));
    return;
  }

  if (req.method === 'GET') {
    const state = await readState(pin);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'private, no-cache, no-store, max-age=0, must-revalidate');
    res.setHeader('Vercel-CDN-Cache-Control', 'no-store');
    res.end(JSON.stringify(state));
    return;
  }

  if (req.method !== 'POST') {
    res.statusCode = 405;
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }

  let raw = '';
  try {
    for await (const chunk of req) raw += new TextDecoder().decode(chunk as Uint8Array);
  } catch {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'Invalid body' }));
    return;
  }

  let payload: any;
  try {
    payload = JSON.parse(raw);
  } catch {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'Invalid body' }));
    return;
  }
  const msg = payload?.msg;
  if (!msg || typeof msg.type !== 'string' || !ALLOWED.has(msg.type) || msg.pin !== pin) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'Invalid message' }));
    return;
  }

  const state = await readState(pin);
  state.events = [...state.events, { id: crypto.randomUUID(), msg }].slice(-MAX_EVENTS);
  state.updatedAt = Date.now();
  const ok = await writeState(pin, state);
  res.statusCode = ok ? 200 : 502;
  res.end(JSON.stringify(ok ? { ok: true } : { error: 'Storage write failed' }));
}
