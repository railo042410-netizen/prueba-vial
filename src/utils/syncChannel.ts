// Multi-tier real-time synchronization layer:
// 1. Server SSE (/api/game/events) & HTTP API (/api/game/join, /api/game/answer, /api/game/stage)
// 2. BroadcastChannel (for instant same-browser cross-tab)
// 3. LocalStorage storage events (fallback cross-tab)
// 4. ntfy.sh public pub/sub relay (fallback for standalone HTML on mobile devices)

export type SyncMessage =
  | { type: 'HOST_HELLO'; pin: string; stage: string; currentQuestionIndex: number; timeRemaining?: number; answeredIds?: string[] }
  | { type: 'STUDENT_JOIN'; pin: string; player: { id: string; name: string; category: string; avatar: string; score?: number } }
  | { type: 'PLAYER_STATE'; pin: string; playerId: string; score: number; stage: string; questionIndex: number; lastShape?: string; lastCorrect?: boolean; lastPoints?: number }
  | { type: 'STUDENT_LEAVE'; pin: string; playerId: string }
  | { type: 'STUDENT_ANSWER'; pin: string; playerId: string; shape: string; timeMs: number; questionIndex?: number }
  | { type: 'GAME_STAGE_CHANGE'; pin: string; stage: string; currentQuestionIndex: number; timeRemaining?: number; totalQuestions?: number }
  | { type: 'QUESTION_START'; pin: string; questionIndex: number; timeLimit: number }
  | { type: 'QUESTION_TIME_UP'; pin: string; questionIndex: number; correctShape: string }
  | { type: 'GAME_OVER'; pin: string; podium: Array<{ id: string; name: string; score: number; rank: number }> };

type MessageCallback = (msg: SyncMessage) => void;

let teacherSessionToken = '';
export function setTeacherSessionToken(token: string) {
  teacherSessionToken = token;
}
export function getTeacherSessionToken() {
  return teacherSessionToken;
}

class MultiTierSyncChannel {
  private channel: BroadcastChannel | null = null;
  private listeners: Set<MessageCallback> = new Set();
  private channelName = 'vialkahoot_channel_sync';
  private sseSource: EventSource | null = null;
  private currentPin: string = '';
  private pollingTimer: NodeJS.Timeout | null = null;
  private ntfyPollTimer: NodeJS.Timeout | null = null;
  private ntfyLastId = '';
  private ntfySeen = new Set<string>();
  private gamePollTimer: NodeJS.Timeout | null = null;
  private gameSeen = new Set<string>();
  private gameSince = 0;

  constructor() {
    // 1. BroadcastChannel
    if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
      try {
        this.channel = new BroadcastChannel(this.channelName);
        this.channel.onmessage = (event) => {
          this.notify(event.data);
        };
      } catch (e) {
        console.warn('BroadcastChannel not available:', e);
      }
    }

    // 2. Storage event listener (cross-tab fallback)
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', (e) => {
        if (e.key === 'vialkahoot_last_msg' && e.newValue) {
          try {
            const data = JSON.parse(e.newValue);
            this.notify(data);
          } catch {
            // Ignore
          }
        }
      });
    }
  }

  // Connect to SSE stream for a specific PIN
  public connectToPin(pin: string, isHost: boolean = false) {
    const cleanPin = pin.trim().replace(/\s+/g, '');
    if (!cleanPin || cleanPin === this.currentPin) return;
    this.currentPin = cleanPin;

    if (this.sseSource) {
      this.sseSource.close();
      this.sseSource = null;
    }
    if (this.pollingTimer) {
      clearInterval(this.pollingTimer);
      this.pollingTimer = null;
    }
    if (this.ntfyPollTimer) {
      clearInterval(this.ntfyPollTimer);
      this.ntfyPollTimer = null;
    }
    if (this.gamePollTimer) {
      clearInterval(this.gamePollTimer);
      this.gamePollTimer = null;
    }
    // Solo mensajes nuevos desde la conexión: evita repetir partidas anteriores.
    this.ntfyLastId = String(Math.floor(Date.now() / 1000) - 3);
    this.ntfySeen.clear();
    this.gameSeen.clear();
    this.gameSince = Date.now() - 1500;

    // Connect to backend Server-Sent Events if running in web environment
    if (typeof window !== 'undefined' && window.location.protocol.startsWith('http')) {
      try {
        const tokenParam = isHost && teacherSessionToken ? `&token=${encodeURIComponent(teacherSessionToken)}` : '';
        const sseUrl = `/api/game/events?pin=${encodeURIComponent(cleanPin)}${tokenParam}`;
        const sse = new EventSource(sseUrl);
        this.sseSource = sse;

        sse.onmessage = (event) => {
          try {
            const data = JSON.parse(event.data);
            if (data && data.type && data.type !== 'CONNECTED') {
              this.notify(data);
            }
          } catch {
            // Ignore
          }
        };

        sse.onerror = () => {
          // If SSE drops, fallback to light polling
          if (!this.pollingTimer && isHost) {
            this.startPolling(cleanPin);
          }
        };
      } catch (e) {
        console.warn('Could not connect to SSE, fallback to polling:', e);
        if (isHost) this.startPolling(cleanPin);
      }
    }

    // ntfy.sh: SSE en tiempo real + sondeo del historial por si se pierde un mensaje.
    try {
      const since = Math.floor(Date.now() / 1000) - 3;
      const ntfySource = new EventSource(`https://ntfy.sh/vialkahoot_${cleanPin}/sse?since=${since}`);
      ntfySource.onmessage = (e) => {
        try {
          const payload = JSON.parse(e.data);
          if (payload?.id) this.rememberNtfy(payload.id);
          if (payload && payload.message) {
            const parsed = JSON.parse(payload.message);
            if (parsed && parsed.type) {
              this.notify(parsed);
            }
          }
        } catch {
          // Ignore
        }
      };
    } catch {
      // Ignore
    }
    this.startNtfyPolling(cleanPin);
    // El estado de Supabase no se sondea: con muchos dispositivos cada lectura
    // descargaba cientos de objetos y saturaba la sincronización. ntfy (SSE + polling)
    // es el transporte ligero; Supabase solo guarda un registro de respaldo.
  }

  // Estado de juego en Supabase: transporte authoritative entre dispositivos.
  private startGamePolling(pin: string): void {
    this.gamePollTimer = setInterval(async () => {
      try {
        const res = await fetch(`/api/game?pin=${encodeURIComponent(pin)}&t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        const events = Array.isArray(data?.events) ? data.events : [];
        for (const ev of events) {
          if (!ev?.id || this.gameSeen.has(ev.id)) continue;
          // Ignora eventos de partidas anteriores: evitar respuestas ya marcadas y GAME_OVER viejo.
          if (typeof ev.at !== 'number' || ev.at < this.gameSince) {
            this.gameSeen.add(ev.id);
            continue;
          }
          this.gameSeen.add(ev.id);
          if (ev.msg?.type) this.notify(ev.msg);
        }
        if (this.gameSeen.size > 500) {
          const oldest = this.gameSeen.values().next().value;
          if (oldest) this.gameSeen.delete(oldest);
        }
      } catch {
        // Sin estado aún: se reintenta en el próximo ciclo.
      }
    }, 2000);
  }

  private rememberNtfy(id: string): void {
    if (this.ntfySeen.has(id)) return;
    this.ntfySeen.add(id);
    this.ntfyLastId = id;
    if (this.ntfySeen.size > 300) {
      const oldest = this.ntfySeen.values().next().value;
      if (oldest) this.ntfySeen.delete(oldest);
    }
  }

  // Recupera mensajes que el SSE pudo perder (red, reconexión, límites).
  private startNtfyPolling(pin: string): void {
    this.ntfyPollTimer = setInterval(async () => {
      try {
        const url = `https://ntfy.sh/vialkahoot_${pin}/json?since=${encodeURIComponent(this.ntfyLastId)}`;
        const res = await fetch(url);
        if (!res.ok) return;
        const text = await res.text();
        for (const line of text.split('\n')) {
          if (!line.trim()) continue;
          const payload = JSON.parse(line);
          if (!payload?.id || this.ntfySeen.has(payload.id)) continue;
          this.rememberNtfy(payload.id);
          if (payload.event !== 'message' || !payload.message) continue;
          const parsed = JSON.parse(payload.message);
          if (parsed && parsed.type) this.notify(parsed);
        }
      } catch {
        // Ignore: el SSE sigue activo.
      }
    }, 2500);
  }

  private startPolling(pin: string) {
    if (this.pollingTimer) clearInterval(this.pollingTimer);
    this.pollingTimer = setInterval(async () => {
      try {
        const res = await fetch(`/api/game/session?pin=${encodeURIComponent(pin)}`);
        if (res.ok) {
          const data = await res.json();
          if (data && data.players && Array.isArray(data.players)) {
            data.players.forEach((p: any) => {
              this.notify({
                type: 'STUDENT_JOIN',
                pin,
                player: p,
              });
            });
          }
        }
      } catch {
        // Ignore network errors
      }
    }, 2500);
  }

  public subscribe(cb: MessageCallback) {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private notify(msg: SyncMessage) {
    this.listeners.forEach((cb) => {
      try {
        cb(msg);
      } catch (err) {
        console.error('Error in sync listener:', err);
      }
    });
  }

  public async send(msg: SyncMessage) {
    // 1. Send via local BroadcastChannel
    if (this.channel) {
      try {
        this.channel.postMessage(msg);
      } catch (err) {
        console.warn('BroadcastChannel error:', err);
      }
    }

    // 2. Send via LocalStorage trigger for other tabs
    try {
      localStorage.setItem('vialkahoot_last_msg', JSON.stringify({ ...msg, _t: Date.now() }));
    } catch {
      // Storage unavailable
    }

    // 3. Dispatch to Server Backend API (Express)
    const pin = msg.pin;
    if (typeof window !== 'undefined' && window.location.protocol.startsWith('http')) {
      try {
        if (msg.type === 'STUDENT_JOIN') {
          await fetch('/api/game/join', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pin, player: msg.player }),
          });
        } else if (msg.type === 'STUDENT_ANSWER') {
          await fetch('/api/game/answer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pin, playerId: msg.playerId, shape: msg.shape, timeMs: msg.timeMs, questionIndex: msg.questionIndex }),
          });
        } else if (msg.type === 'PLAYER_STATE') {
          await fetch('/api/game/score', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(teacherSessionToken ? { Authorization: `Bearer ${teacherSessionToken}` } : {}),
            },
            body: JSON.stringify({ pin, playerId: msg.playerId, score: msg.score, lastShape: msg.lastShape }),
          });
        } else if (
          msg.type === 'QUESTION_START' ||
          msg.type === 'QUESTION_TIME_UP' ||
          msg.type === 'GAME_OVER' ||
          msg.type === 'GAME_STAGE_CHANGE'
        ) {
          await fetch('/api/game/stage', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(teacherSessionToken ? { Authorization: `Bearer ${teacherSessionToken}` } : {}),
            },
            body: JSON.stringify({
              pin,
              stage:
                msg.type === 'QUESTION_START'
                  ? 'question'
                  : msg.type === 'QUESTION_TIME_UP'
                  ? 'question-result'
                  : msg.type === 'GAME_OVER'
                  ? 'podium'
                  : msg.stage,
              currentQuestionIndex: (msg as any).questionIndex ?? (msg as any).currentQuestionIndex,
              timeLimit: (msg as any).timeLimit,
              correctShape: (msg as any).correctShape,
              podium: (msg as any).podium,
            }),
          });
        }
      } catch (err) {
        console.warn('Server API push failed, relying on pub/sub:', err);
      }
    }

    // Persistir en el estado de juego (Supabase): sincronización confiable entre dispositivos.
    // Solo se registra lo esencial: ni latidos ni puntajes (evita crecer sin límite).
    const PERSIST = new Set(['STUDENT_JOIN', 'STUDENT_ANSWER', 'QUESTION_START', 'QUESTION_TIME_UP', 'GAME_OVER', 'GAME_STAGE_CHANGE']);
    if (PERSIST.has(msg.type)) {
      try {
        await fetch(`/api/game?pin=${encodeURIComponent(pin)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ msg }),
        });
      } catch {
        // ntfy / BroadcastChannel siguen como respaldo.
      }
    }

    // 4. Publicar en ntfy.sh vía relay propio: ntfy bloquea POSTs con Origin de navegador.
    try {
      const relay = await fetch(`/api/relay?topic=${encodeURIComponent(pin)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(msg),
      });
      if (!relay.ok) throw new Error('relay failed');
    } catch {
      // Fallback para el HTML autónomo (sin relay): publicación directa.
      fetch(`https://ntfy.sh/vialkahoot_${pin}`, {
        method: 'POST',
        body: JSON.stringify(msg),
      }).catch(() => {});
    }
  }
}

export const syncBus = new MultiTierSyncChannel();
