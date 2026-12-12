import { Question, ShapeType } from '../types/game';

const OPTION_LABELS: Record<ShapeType, string> = {
  triangle: 'Opción A',
  square: 'Opción B',
  circle: 'Opción C',
  diamond: 'Opción D',
};

const VOICE_KEY = 'vialkahoot_voice_enabled';
const VOICES = ['es-MX-DaliaNeural', 'es-CL-CatalinaNeural'];
const API_VOICE = VOICES[0];
const MAX_API_TEXT = 800;

const FEMALE_HINTS = [
  'salome', 'salomé', 'dalia', 'elena', 'paloma', 'ximena', 'elvira',
  'sabina', 'helena', 'laura', 'monica', 'mónica', 'camila', 'sofia', 'sofía',
  'valentina', 'marta', 'carmen', 'rosa', 'female', 'mujer', 'google español',
];
const MALE_HINTS = [
  'raul', 'raúl', 'jorge', 'pablo', 'diego', 'carlos', 'miguel', 'juan',
  'alonso', 'alvaro', 'álvaro', 'male', 'hombre',
];

class SpeechManager {
  private voice: SpeechSynthesisVoice | null = null;
  private voicesLoaded = false;
  private enabled: boolean;
  private audio: HTMLAudioElement | null = null;
  private token = 0;
  private pendingResolve: (() => void) | null = null;
  private stopCurrent: (() => void) | null = null;
  private cache = new Map<string, string>();
  private cacheOrder: string[] = [];
  private apiFailures = 0;

  constructor() {
    try {
      this.enabled = localStorage.getItem(VOICE_KEY) !== 'false';
    } catch {
      this.enabled = true;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      this.refreshVoices();
      try {
        window.speechSynthesis.addEventListener('voiceschanged', () => this.refreshVoices());
      } catch {
        window.speechSynthesis.onvoiceschanged = () => this.refreshVoices();
      }
    }
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(value: boolean) {
    this.enabled = value;
    try {
      localStorage.setItem(VOICE_KEY, value ? 'true' : 'false');
    } catch {
      // ignore
    }
    if (!value) this.cancel();
  }

  toggle(): boolean {
    this.setEnabled(!this.enabled);
    return this.enabled;
  }

  private refreshVoices() {
    if (!('speechSynthesis' in window)) return;
    const voices = window.speechSynthesis.getVoices();
    if (!voices.length) return;
    this.voicesLoaded = true;
    const spanish = voices.filter((v) => /^es([-_]|$)/i.test(v.lang));
    const pool = spanish.length ? spanish : voices;
    const scored = pool.map((voice) => {
      const name = voice.name.toLowerCase();
      const lang = voice.lang.toLowerCase();
      let score = 0;
      if (FEMALE_HINTS.some((h) => name.includes(h))) score += 200;
      if (MALE_HINTS.some((h) => name.includes(h))) score -= 150;
      if (/(natural|neural|premium|enhanced|online)/.test(name)) score += 100;
      if (lang.startsWith('es-co')) score += 30;
      else if (lang.startsWith('es-mx') || lang.startsWith('es-us')) score += 20;
      else if (lang.startsWith('es')) score += 10;
      return { voice, score };
    });
    scored.sort((a, b) => b.score - a.score);
    this.voice = scored[0]?.voice || null;
  }

  cancel() {
    this.token += 1;
    if (this.stopCurrent) {
      try { this.stopCurrent(); } catch { /* ignore */ }
      this.stopCurrent = null;
    }
    if (this.audio) {
      try { this.audio.pause(); } catch { /* ignore */ }
      this.audio = null;
    }
    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
    }
    const resolve = this.pendingResolve;
    this.pendingResolve = null;
    if (resolve) resolve();
  }

  private buildQuestionText(question: Question): string {
    const options = question.options.map((o) => `${OPTION_LABELS[o.shape]}: ${o.text}`);
    // Puntuación natural (sin SSML): el problema del enunciado se separa con pausa y las opciones con punto.
    return `${question.question} Las opciones son: ${options.join('. ')}.`;
  }

  // Alterna Dalia y Catalina de forma determinista: la misma pregunta siempre usa la misma voz.
  private voiceForQuestion(question: Question): string {
    let sum = 0;
    for (let i = 0; i < question.id.length; i++) sum += question.id.charCodeAt(i);
    return VOICES[sum % VOICES.length];
  }

  speakQuestion(question: Question): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    return this.speak(this.buildQuestionText(question), this.voiceForQuestion(question));
  }

  speak(text: string, voice: string = API_VOICE): Promise<void> {
    if (!this.enabled || !text.trim()) return Promise.resolve();
    this.cancel();
    const token = this.token;
    return new Promise<void>((resolve) => {
      this.pendingResolve = resolve;
      void this.run(text, token, voice);
    });
  }

  private async run(text: string, token: number, voice: string) {
    const chunks = this.splitText(text, MAX_API_TEXT);
    for (let i = 0; i < chunks.length; i++) {
      if (token !== this.token) return;
      const result = await this.playViaApi(chunks[i], token, voice);
      if (token !== this.token) return;
      if (result === 'ended') continue;
      if (result === 'cancelled') return;
      await this.speakViaBrowser(chunks.slice(i).join(' '), token);
      this.finish(token);
      return;
    }
    this.finish(token);
  }

  private async playViaApi(text: string, token: number, voice: string): Promise<'ended' | 'failed' | 'cancelled'> {
    if (this.apiFailures >= 2) return 'failed';
    const key = `${voice}::${text}`;
    let url = this.cache.get(key);
    if (!url) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);
        const response = await fetch(
          `/api/tts?voice=${encodeURIComponent(voice)}&text=${encodeURIComponent(text)}`,
          { signal: controller.signal }
        );
        clearTimeout(timeout);
        if (!response.ok) throw new Error('bad status');
        const blob = await response.blob();
        if (!blob.size) throw new Error('empty');
        url = URL.createObjectURL(blob);
        this.cache.set(key, url);
        this.cacheOrder.push(key);
        if (this.cacheOrder.length > 30) {
          const oldest = this.cacheOrder.shift();
          if (oldest) {
            const old = this.cache.get(oldest);
            if (old) URL.revokeObjectURL(old);
            this.cache.delete(oldest);
          }
        }
        this.apiFailures = 0; // no dejar el fallback al navegador "pegado" tras fallos previos
      } catch {
        this.apiFailures += 1;
        return 'failed';
      }
    }
    if (token !== this.token) return 'cancelled';
    return this.playUrl(url, token);
  }

  private playUrl(url: string, token: number): Promise<'ended' | 'failed' | 'cancelled'> {
    return new Promise((resolve) => {
      if (token !== this.token) { resolve('cancelled'); return; }
      const audio = new Audio(url);
      this.audio = audio;
      let settled = false;
      const settle = (result: 'ended' | 'failed' | 'cancelled') => {
        if (settled) return;
        settled = true;
        audio.onended = null;
        audio.onerror = null;
        if (this.audio === audio) this.audio = null;
        if (this.stopCurrent === stop) this.stopCurrent = null;
        resolve(result);
      };
      const stop = () => settle('cancelled');
      this.stopCurrent = stop;
      audio.onended = () => settle('ended');
      audio.onerror = () => settle('failed');
      audio.play().catch(() => settle('failed'));
      window.setTimeout(() => { if (token === this.token) settle('ended'); }, 45000);
    });
  }

  private speakViaBrowser(text: string, token: number): Promise<void> {
    if (!('speechSynthesis' in window) || !text.trim()) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const synth = window.speechSynthesis;
      try { synth.cancel(); } catch { /* ignore */ }
      if (!this.voicesLoaded) this.refreshVoices();
      const parts = this.splitText(text, 220);
      let index = 0;
      let settled = false;
      let watchdog: number | undefined;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (watchdog !== undefined) window.clearTimeout(watchdog);
        if (this.stopCurrent === stop) this.stopCurrent = null;
        resolve();
      };
      const stop = () => { try { synth.cancel(); } catch { /* ignore */ } finish(); };
      this.stopCurrent = stop;
      // Algunos navegadores no disparan `onend` con voces en red: watchdog obligatorio.
      watchdog = window.setTimeout(() => {
        try { synth.cancel(); } catch { /* ignore */ }
        finish();
      }, 20000);
      const next = () => {
        if (token !== this.token || index >= parts.length) { finish(); return; }
        const utterance = new SpeechSynthesisUtterance(parts[index++]);
        if (this.voice) utterance.voice = this.voice;
        utterance.lang = this.voice?.lang || 'es-CO';
        utterance.rate = 0.92;
        utterance.pitch = 1.02;
        utterance.volume = 1;
        utterance.onend = next;
        utterance.onerror = next;
        try { synth.speak(utterance); } catch { next(); }
      };
      next();
    });
  }

  private finish(token: number) {
    if (token !== this.token) return;
    const resolve = this.pendingResolve;
    this.pendingResolve = null;
    if (resolve) resolve();
  }

  private splitText(text: string, maxLen: number): string[] {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    if (clean.length <= maxLen) return [clean];
    const chunks: string[] = [];
    let current = '';
    for (const sentence of clean.split(/(?<=[.!?])\s+/)) {
      if ((current + ' ' + sentence).length > maxLen) {
        if (current) chunks.push(current.trim());
        current = sentence;
      } else {
        current = current ? `${current} ${sentence}` : sentence;
      }
    }
    if (current) chunks.push(current.trim());
    return chunks.filter(Boolean);
  }
}

export const speechManager = new SpeechManager();
