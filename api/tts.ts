import { synthesizeSpeech, sanitizeText, sanitizeVoice } from '../server/tts.ts';

function getQuery(req: any): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = {};
  if (req && req.query && typeof req.query === 'object') {
    for (const key of Object.keys(req.query)) {
      const value = req.query[key];
      result[key] = Array.isArray(value) ? value[0] : (value == null ? undefined : String(value));
    }
    return result;
  }
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    url.searchParams.forEach((value, key) => {
      result[key] = value;
    });
  } catch {
    // ignore
  }
  return result;
}

export default async function handler(req: any, res: any): Promise<void> {
  if (req.method !== 'GET') {
    res.statusCode = 405;
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }
  const query = getQuery(req);
  const text = sanitizeText(query.text ?? '');
  if (!text) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'Texto requerido' }));
    return;
  }
  try {
    const audio = await synthesizeSpeech(text, sanitizeVoice(query.voice ?? ''));
    res.statusCode = 200;
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Content-Length', String(audio.length));
    res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800');
    res.end(audio);
  } catch {
    res.statusCode = 502;
    res.end(JSON.stringify({ error: 'No se pudo generar la voz' }));
  }
}
