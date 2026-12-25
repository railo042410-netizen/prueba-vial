// Estado de juego persistente en Supabase Storage, sin dependencias externas.
// Cada mensaje es un objeto independiente (escritura atómica) y el GET solo
// descarga los eventos posteriores a `since` (lectura incremental ligera).
const BUCKET = 'vial_game';
const MAX_EVENTS = 60;

function getPin(req: any): string {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    return (url.searchParams.get('pin') || '').trim();
  } catch {
    return '';
  }
}

function getSince(req: any): string {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    return (url.searchParams.get('since') || '').replace(/[^0-9]/g, '').slice(0, 13);
  } catch {
    return '';
  }
}

function credentials() {
  const url = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '';
  return { url, key, headers: { apikey: key, Authorization: `Bearer ${key}` } };
}

function noCache(res: any) {
  res.setHeader('Cache-Control', 'private, no-cache, no-store, max-age=0, must-revalidate');
  res.setHeader('Vercel-CDN-Cache-Control', 'no-store');
}

async function readEvents(pin: string, since: string) {
  const { url, headers } = credentials();
  const prefix = `events/${pin}/`;
  try {
    const listRes = await fetch(`${url}/storage/v1/object/list/${BUCKET}`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prefix,
        limit: MAX_EVENTS,
        offset: 0,
        sortBy: { column: 'name', order: 'desc' },
      }),
      cache: 'no-store',
    });
    if (!listRes.ok) return [] as Array<{ id: string; ts: string; msg: any }>;
    const items = await listRes.json();
    if (!Array.isArray(items)) return [] as Array<{ id: string; ts: string; msg: any }>;
    // Solo objetos más nuevos que `since`:_NORMALMENTE 0-3 por sondeo.
    const fresh = items.filter((item: any) => typeof item.name === 'string' && (!since || item.name.slice(0, 13) > since));
    const events = await Promise.all(
      fresh.map(async (item: any) => {
        try {
          const objRes = await fetch(`${url}/storage/v1/object/${BUCKET}/${prefix}${encodeURIComponent(item.name)}`, {
            headers,
            cache: 'no-store',
          });
          if (!objRes.ok) return null;
          const data = await objRes.json();
          return data?.id && data?.msg ? { id: data.id, ts: item.name.slice(0, 13), msg: data.msg } : null;
        } catch {
          return null;
        }
      })
    );
    return events
      .filter((e): e is { id: string; ts: string; msg: any } => Boolean(e))
      .sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  } catch {
    return [] as Array<{ id: string; ts: string; msg: any }>;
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
  const { url, key, headers } = credentials();
  if (!url || !key) {
    res.statusCode = 503;
    res.end(JSON.stringify({ error: 'Storage not configured' }));
    return;
  }

  if (req.method === 'GET') {
    // init=1: el servidor entrega el cursor inicial (sin reloj del cliente) y eventos recientes.
    if (new URL(req.url || '/', 'http://localhost').searchParams.get('init') === '1') {
      const cursor = String(Date.now() - 8000).padStart(13, '0');
      const events = await readEvents(pin, cursor);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      noCache(res);
      res.end(JSON.stringify({ events, since: cursor }));
      return;
    }
    const events = await readEvents(pin, getSince(req));
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    noCache(res);
    res.end(JSON.stringify({ events }));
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

  const id = crypto.randomUUID();
  const ts = String(Date.now()).padStart(13, '0');
  const name = `${ts}-${id}.json`;
  try {
    const upstream = await fetch(`${url}/storage/v1/object/${BUCKET}/events/${pin}/${name}`, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ id, msg }),
    });
    res.statusCode = upstream.ok ? 200 : 502;
    res.end(JSON.stringify(upstream.ok ? { ok: true } : { error: 'Storage write failed' }));
  } catch {
    res.statusCode = 502;
    res.end(JSON.stringify({ error: 'Storage write failed' }));
  }
}
