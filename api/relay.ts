// Proxy de publicación a ntfy.sh.
// ntfy bloquea los POST que llegan con Origin de un navegador (403 error 40399),
// así que el cliente publica en este endpoint de mismo origen y la función lo reenvía.
export default async function handler(req: any, res: any): Promise<void> {
  if (req.method !== 'POST') {
    res.statusCode = 405;
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }

  const url = new URL(req.url || '/', 'http://localhost');
  const topic = (url.searchParams.get('topic') || '').trim();
  if (!/^\d{6}$/.test(topic)) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'Invalid topic' }));
    return;
  }

  let body = '';
  try {
    for await (const chunk of req) {
      body += new TextDecoder().decode(chunk as Uint8Array);
    }
  } catch {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'Invalid body' }));
    return;
  }
  if (!body || body.length > 8192) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'Invalid body' }));
    return;
  }

  try {
    const upstream = await fetch(`https://ntfy.sh/vialkahoot_${topic}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    if (!upstream.ok) {
      res.statusCode = 502;
      res.end(JSON.stringify({ error: 'Relay failed' }));
      return;
    }
    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true }));
  } catch {
    res.statusCode = 502;
    res.end(JSON.stringify({ error: 'Relay failed' }));
  }
}
