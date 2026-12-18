// Banco de preguntas persistente (Supabase Storage). Las ediciones hechas en el
// panel "Editar Preguntas" quedan guardadas para todos los dispositivos y despliegues.
const BUCKET = 'vial_game';
const KEY = 'questions.json';

function credentials() {
  const url = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '';
  return { url, key, headers: { apikey: key, Authorization: `Bearer ${key}` } };
}

function validQuestions(list: unknown): list is Array<Record<string, unknown>> {
  return (
    Array.isArray(list) &&
    list.length > 0 &&
    list.length <= 300 &&
    !JSON.stringify(list).includes(String.fromCharCode(0xfffd)) &&
    list.every(
      (q) =>
        q &&
        typeof q === 'object' &&
        typeof (q as any).id === 'string' &&
        typeof (q as any).question === 'string' &&
        (q as any).question.length > 0 &&
        Array.isArray((q as any).options) &&
        (q as any).options.length === 4 &&
        ['triangle', 'square', 'circle', 'diamond'].includes((q as any).correctShape)
    )
  );
}

export default async function handler(req: any, res: any): Promise<void> {
  const { url, key, headers } = credentials();
  if (!url || !key) {
    res.statusCode = 503;
    res.end(JSON.stringify({ error: 'Storage not configured' }));
    return;
  }
  const objectUrl = `${url}/storage/v1/object/${BUCKET}/${KEY}`;

  if (req.method === 'GET') {
    try {
      const upstream = await fetch(`${objectUrl}?t=${Date.now()}`, { headers, cache: 'no-store' });
      if (!upstream.ok) {
        res.statusCode = 200;
        res.setHeader('Cache-Control', 'private, no-cache, no-store, max-age=0, must-revalidate');
        res.setHeader('Vercel-CDN-Cache-Control', 'no-store');
        res.end(JSON.stringify({ questions: null }));
        return;
      }
      const data = await upstream.json();
      res.statusCode = 200;
      res.setHeader('Cache-Control', 'private, no-cache, no-store, max-age=0, must-revalidate');
      res.setHeader('Vercel-CDN-Cache-Control', 'no-store');
      res.end(JSON.stringify({ questions: Array.isArray(data?.questions) ? data.questions : null, updatedAt: data?.updatedAt || 0 }));
    } catch {
      res.statusCode = 200;
      res.end(JSON.stringify({ questions: null }));
    }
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
  if (!validQuestions(payload?.questions)) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'Invalid questions' }));
    return;
  }

  try {
    const upstream = await fetch(objectUrl, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'x-upsert': 'true',
      },
      body: JSON.stringify({ questions: payload.questions, updatedAt: Date.now() }),
    });
    res.statusCode = upstream.ok ? 200 : 502;
    res.end(JSON.stringify(upstream.ok ? { ok: true } : { error: 'Storage write failed' }));
  } catch {
    res.statusCode = 502;
    res.end(JSON.stringify({ error: 'Storage write failed' }));
  }
}
