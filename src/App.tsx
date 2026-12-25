import { useState, useEffect, useRef, useCallback } from 'react';
import { GameStage, Player, Question, ShapeType } from './types/game';
import { DEFAULT_QUESTIONS } from './data/defaultQuestions';
import { HostLobby } from './components/HostLobby';
import { HostQuestion } from './components/HostQuestion';
import { HostResults } from './components/HostResults';
import { HostPodium } from './components/HostPodium';
import { StudentView } from './components/StudentView';
import { QuestionManagerModal } from './components/QuestionManagerModal';
import { syncBus, SyncMessage } from './utils/syncChannel';
import { soundManager } from './utils/sound';
import { getSingleHtmlContent } from './utils/generateSingleHtml';
import { InstallAppModal } from './components/InstallAppModal';
import { OfflineIndicator } from './components/OfflineIndicator';
import { TeacherGate } from './components/TeacherGate';
import { SubaccountsPanel } from './components/SubaccountsPanel';
import { JoinQrBadge } from './components/JoinQrBadge';
import { authorizeInstall } from './utils/installGuard';
import { speechManager } from './utils/speech';
import { Smartphone, Monitor, Columns } from 'lucide-react';

function computePublicBaseUrl(): string {
  if (typeof window === 'undefined') return '';
  const saved = localStorage.getItem('vialkahoot_custom_base_url');
  if (saved && saved.trim()) return saved.trim();

  return window.location.origin + window.location.pathname;
}

const BANK_VERSION_KEY = 'vialkahoot_bank_version';
const BANK_VERSION = '45-oficiales-v1';

// Upgrade old caches (14 questions) to the official 45-question bank, keeping
// edits to official questions and any teacher-created questions.
function loadQuestions(): Question[] {
  try {
    const saved = localStorage.getItem('vialkahoot_questions');
    const version = localStorage.getItem(BANK_VERSION_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) {
        if (version === BANK_VERSION) return parsed as Question[];

        const officialIds = new Set(DEFAULT_QUESTIONS.map((q) => q.id));
        const byId = new Map<string, Question>();
        parsed.forEach((q: Question) => {
          if (q && q.id && q.question) byId.set(q.id, q);
        });
        const official = DEFAULT_QUESTIONS.map((q) => byId.get(q.id) || q);
        const custom = parsed.filter((q: Question) => q && q.id && q.question && !officialIds.has(q.id));
        const merged = [...official, ...custom];

        localStorage.setItem('vialkahoot_questions', JSON.stringify(merged));
        localStorage.setItem(BANK_VERSION_KEY, BANK_VERSION);
        return merged;
      }
    }
  } catch {
    // Ignore malformed storage and fall back to the official bank
  }
  try {
    localStorage.setItem(BANK_VERSION_KEY, BANK_VERSION);
  } catch {
    // Ignore
  }
  return DEFAULT_QUESTIONS;
}

// Fisher-Yates con entropy criptográfica para el modo aleatorio.
function shuffleQuestions(list: Question[]): Question[] {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const rand = crypto.getRandomValues(new Uint32Array(1))[0] / 0x100000000;
    const j = Math.floor(rand * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export default function App() {
  // Detect role from URL query param
  const urlParams = new URLSearchParams(window.location.search);
  const paramPin = urlParams.get('pin');
  const paramRole = urlParams.get('role');

  const [role, setRole] = useState<'host' | 'student'>(
    paramRole === 'student' || Boolean(paramPin) ? 'student' : 'host'
  );
  const [teacherReady, setTeacherReady] = useState(false);
  const [isMaster, setIsMaster] = useState(false);
  const [isSubaccountsOpen, setIsSubaccountsOpen] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(() => speechManager.isEnabled);
  const handleTeacherReady = useCallback(() => setTeacherReady(true), []);

  useEffect(() => {
    if (!teacherReady) return;
    const token = sessionStorage.getItem('vial_teacher_token');
    if (!token) {
      setIsMaster(false);
      return;
    }
    void fetch('/api/teacher/me', { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => setIsMaster(data?.teacher?.role === 'master'))
      .catch(() => setIsMaster(false));
  }, [teacherReady]);
  const handleToggleVoice = useCallback(() => {
    const enabled = speechManager.toggle();
    setVoiceEnabled(enabled);
  }, []);
  const handleSpeechActive = useCallback((active: boolean) => {
    isSpeechActiveRef.current = active;
    setIsSpeechActive(active);
    // Cuando termina la lectura (incluida la opción D), se arranca el cronómetro.
    if (!active) speechDoneRef.current?.();
  }, []);
  const [dualView, setDualView] = useState(false);

  // --- HOST STATE ---
  // El PIN debe sobrevivir recargas: si cambia, los alumnos ya conectados dejan de sincronizar.
  const [pin, setPin] = useState(() => {
    try {
      const saved = localStorage.getItem('vialkahoot_host_pin');
      if (saved && /^\d{6}$/.test(saved)) return saved;
    } catch {
      // ignore
    }
    const fresh = Math.floor(100000 + Math.random() * 900000).toString();
    try { localStorage.setItem('vialkahoot_host_pin', fresh); } catch { /* ignore */ }
    return fresh;
  });

  const [questions, setQuestions] = useState<Question[]>(loadQuestions);
  const [gameQuestions, setGameQuestions] = useState<Question[]>(questions);
  const [randomMode, setRandomMode] = useState(() => {
    try {
      return localStorage.getItem('vialkahoot_random_mode') === 'true';
    } catch {
      return false;
    }
  });

  // Carga el banco guardado en la base de datos; si no existe, lo inicializa con el banco local.
  useEffect(() => {
    let cancelled = false;
    const initial = loadQuestions();
    fetch('/api/questions?t=' + Date.now(), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (Array.isArray(data?.questions) && data.questions.length > 0) {
          setQuestions(data.questions as Question[]);
          try { localStorage.setItem('vialkahoot_questions', JSON.stringify(data.questions)); } catch { /* ignore */ }
        } else {
          void fetch('/api/questions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ questions: initial }),
          }).catch(() => { /* modo sin backend */ });
        }
      })
      .catch(() => { /* modo sin backend */ });
    return () => { cancelled = true; };
  }, []);

  const handleToggleRandomMode = useCallback(() => {
    setRandomMode((prev) => {
      const next = !prev;
      try { localStorage.setItem('vialkahoot_random_mode', String(next)); } catch { /* ignore */ }
      return next;
    });
  }, []);

  const [isQuestionManagerOpen, setIsQuestionManagerOpen] = useState(false);
  const [isInstallModalOpen, setIsInstallModalOpen] = useState(false);
  const [players, setPlayers] = useState<Player[]>([]);
  const [stage, setStage] = useState<GameStage>('lobby');
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [timeRemaining, setTimeRemaining] = useState(20);
  const [isSpeechActive, setIsSpeechActive] = useState(false);
  const isSpeechActiveRef = useRef(false);
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const timerStartedRef = useRef(false);
  const timerGenRef = useRef(0);
  const speechDoneRef = useRef<(() => void) | null>(null);
  const playersRef = useRef(players);
  playersRef.current = players;
  const timeRemainingRef = useRef(timeRemaining);
  timeRemainingRef.current = timeRemaining;
  const answeredKeysRef = useRef(new Set<string>());
  const stageRef = useRef(stage);
  stageRef.current = stage;
  const gameStateRef = useRef({ stage, currentQuestionIndex, timeRemaining });
  gameStateRef.current = { stage, currentQuestionIndex, timeRemaining };

  // Latido de estado del host: si se pierde un QUESTION_START (ntfy/pub-sub),
  // los alumnos se autoreparan al recibir el estado actual en los próximos segundos.
  useEffect(() => {
    if (role !== 'host') return;
    const sendHello = () => {
      const s = gameStateRef.current;
      void syncBus.send({
        type: 'HOST_HELLO',
        pin,
        stage: s.stage,
        currentQuestionIndex: s.currentQuestionIndex,
        timeRemaining: s.timeRemaining,
        answeredIds: playersRef.current.filter((p) => p.lastAnswer).map((p) => p.id),
      });
    };
    sendHello();
    const id = setInterval(sendHello, 4000);
    return () => clearInterval(id);
  }, [role, pin]);

  const [baseUrl, setBaseUrl] = useState<string>(computePublicBaseUrl);

  useEffect(() => {
    fetch('/api/config')
      .then((r) => r.json())
      .then((data) => {
        if (data && data.appUrl) {
          const publicUrl = data.appUrl;
          if (!localStorage.getItem('vialkahoot_custom_base_url')) {
            // Only auto-adopt if publicUrl is a production domain (not the internal private ais-dev sandbox)
            if (!publicUrl.includes('ais-dev-')) {
              setBaseUrl(publicUrl);
            }
          }
        }
      })
      .catch(() => {});
  }, []);

  const handleUpdateBaseUrl = (newUrl: string) => {
    let clean = newUrl.trim();
    if (!clean) {
      localStorage.removeItem('vialkahoot_custom_base_url');
      setBaseUrl(computePublicBaseUrl());
    } else {
      if (!/^https?:\/\//i.test(clean)) {
        clean = 'https://' + clean;
      }
      localStorage.setItem('vialkahoot_custom_base_url', clean);
      setBaseUrl(clean);
    }
  };

  const cleanBase = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  const joinUrl = `${cleanBase}?pin=${pin}&role=student`;

  // Guarda el banco en el navegador y en la base de datos (definitivo para todos los dispositivos).
  const persistQuestions = (updated: Question[]) => {
    setQuestions(updated);
    try {
      localStorage.setItem('vialkahoot_questions', JSON.stringify(updated));
    } catch (e) {
      console.warn('Could not save to localStorage:', e);
    }
    void fetch('/api/questions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ questions: updated }),
    }).catch(() => {
      console.warn('Could not save questions to the server');
    });
  };

  const handleSaveQuestions = (updated: Question[]) => persistQuestions(updated);

  // Update time limit globally for all questions in this session
  const handleUpdateGlobalTime = (newSeconds: number) => {
    const updated = questions.map((q) => ({
      ...q,
      timeLimit: newSeconds,
    }));
    persistQuestions(updated);
    try {
      localStorage.setItem('vialkahoot_default_time_limit', newSeconds.toString());
    } catch (e) {
      console.warn('Could not save default time:', e);
    }
  };

  // Add extra seconds on-the-fly during an active question
  const handleAddTime = (seconds: number) => {
    setTimeRemaining((prev) => Math.max(1, prev + seconds));
  };

  const handleRegeneratePin = () => {
    const newPin = Math.floor(100000 + Math.random() * 900000).toString();
    try { localStorage.setItem('vialkahoot_host_pin', newPin); } catch { /* ignore */ }
    setPin(newPin);
  };

  // Add demo players for CEA simulation
  const handleAddDemoPlayers = () => {
    const demoCandidates: Array<{ name: string; category: Player['category']; avatar: string }> = [
      { name: 'Carlos Mario (Medellín)', category: 'A2', avatar: '🏍️' },
      { name: 'Valentina Gómez (Bogotá)', category: 'B1', avatar: '🚗' },
      { name: 'Andrés Felipe (Cali)', category: 'C1', avatar: '🚕' },
      { name: 'Camila Ospina (B/manga)', category: 'B1', avatar: '🚙' },
      { name: 'Javier Restrepo (Pereira)', category: 'C2', avatar: '🚛' },
    ];

    const currentNames = new Set(players.map((p) => p.name));
    const available = demoCandidates.filter((c) => !currentNames.has(c.name));
    const toAdd = available.slice(0, 3);

    if (toAdd.length === 0) {
      alert('Ya se han añadido los alumnos de demostración.');
      return;
    }

    const newPlayers: Player[] = toAdd.map((c, i) => ({
      id: `bot-${Date.now()}-${i}`,
      name: c.name,
      category: c.category,
      avatar: c.avatar,
      score: 0,
      streak: 0,
      connectedAt: Date.now(),
    }));

    playersRef.current = [...playersRef.current, ...newPlayers];
    setPlayers(playersRef.current);
    soundManager.playChime();
  };

  const handleRemovePlayer = (id: string) => {
    playersRef.current = playersRef.current.filter((p) => p.id !== id);
    setPlayers(playersRef.current);
  };

  // Export standalone single HTML — solo tras autorización docente del dispositivo
  const handleExportHtml = async () => {
    try {
      const auth = await authorizeInstall('html');
      const html = getSingleHtmlContent(auth.grant ? {
        ...auth.grant,
        token: auth.token,
        deviceId: auth.deviceId,
        local: auth.local,
      } : { local: true, deviceId: auth.deviceId });
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'Vial_interactivo_Ley769.html';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'No se pudo autorizar la descarga.');
    }
  };

  // Connect syncBus to Host PIN and listen for student events
  useEffect(() => {
    if (role === 'host') {
      syncBus.connectToPin(pin, true);
    }
  }, [role, pin]);

  // Listen to incoming student messages in Host mode
  useEffect(() => {
    const cleanHostPin = pin.trim().replace(/\s+/g, '');

    const unsubscribe = syncBus.subscribe((msg: SyncMessage) => {
      if (role !== 'host') return;
      const cleanMsgPin = (msg.pin || '').trim().replace(/\s+/g, '');
      if (cleanMsgPin !== cleanHostPin) return;

      if (msg.type === 'STUDENT_JOIN') {
        const previous = playersRef.current.find((p) => p.id === msg.player.id);
        const restoredScore = previous?.score ?? (Number(msg.player.score) || 0);
        const updated = playersRef.current.some((p) => p.id === msg.player.id)
          ? playersRef.current.map((p) =>
              p.id === msg.player.id
                ? {
                    ...p,
                    name: msg.player.name,
                    category: (msg.player.category as Player['category']) || 'B1',
                    avatar: msg.player.avatar || '🚗',
                    connectedAt: Date.now(),
                  }
                : p
            )
          : [
              ...playersRef.current,
              {
                id: msg.player.id,
                name: msg.player.name,
                category: (msg.player.category as Player['category']) || 'B1',
                avatar: msg.player.avatar || '🚗',
                score: restoredScore,
                streak: previous?.streak ?? 0,
                lastAnswer: previous?.lastAnswer,
                connectedAt: Date.now(),
              },
            ];
        playersRef.current = updated;
        setPlayers(updated);
        // Send the authoritative score/stage back to a reconnected student.
        syncBus.send({
          type: 'PLAYER_STATE',
          pin: cleanHostPin,
          playerId: msg.player.id,
          score: restoredScore,
          stage: stageRef.current,
          questionIndex: currentQuestionIndex,
          lastShape: previous?.lastAnswer?.shape,
          lastCorrect: previous?.lastAnswer?.isCorrect,
          lastPoints: previous?.lastAnswer?.pointsEarned,
        });
        soundManager.playChime();
      } else if (msg.type === 'STUDENT_ANSWER') {
        const currentQ = gameQuestions[currentQuestionIndex];
        if (!currentQ) return;
        // Deduplicación por pregunta+alumno: evita doble puntaje con canales duplicados.
        const key = `${cleanHostPin}:${currentQuestionIndex}:${msg.playerId}`;
        if (answeredKeysRef.current.has(key)) return;
        const prior = playersRef.current.find((p) => p.id === msg.playerId);
        if (!prior || prior.lastAnswer) return;
        // La deduplicación se hace con answeredKeysRef y cursor del servidor (sin reloj local).
        if (typeof msg.questionIndex === 'number' && msg.questionIndex !== currentQuestionIndex) return;

        const isCorrect = msg.shape === currentQ.correctShape;
        const timeLimit = currentQ.timeLimit || 20;
        const timeRatio = Math.max(0, Math.min(1, timeRemainingRef.current / timeLimit));
        const pointsEarned = isCorrect ? Math.round(500 + 500 * timeRatio) : 0;
        const newStreak = isCorrect ? prior.streak + 1 : 0;
        const streakBonus = isCorrect && newStreak > 1 ? (newStreak - 1) * 50 : 0;
        const total = pointsEarned + streakBonus;

        answeredKeysRef.current.add(key);
        const updated = playersRef.current.map((p) =>
          p.id === msg.playerId
            ? {
                ...p,
                score: p.score + total,
                streak: newStreak,
                lastAnswer: {
                  shape: msg.shape as ShapeType,
                  isCorrect,
                  timeMs: msg.timeMs,
                  pointsEarned: total,
                },
              }
            : p
        );
        // Ref sincrónico: varias respuestas en el mismo tick no se pisan.
        playersRef.current = updated;
        setPlayers(updated);

        syncBus.send({
          type: 'PLAYER_STATE',
          pin: cleanHostPin,
          playerId: msg.playerId,
          score: prior.score + total,
          stage: stageRef.current,
          questionIndex: currentQuestionIndex,
          lastShape: msg.shape,
          lastCorrect: isCorrect,
          lastPoints: total,
        });
      }
    });

    // Session poll to catch all joined students
    const pollTimer = setInterval(async () => {
      if (role !== 'host') return;
      try {
        const res = await fetch(`/api/game/session?pin=${encodeURIComponent(cleanHostPin)}`);
        if (res.ok) {
          const data = await res.json();
          if (data && data.players && Array.isArray(data.players)) {
            const existingIds = new Set(playersRef.current.map((p) => p.id));
            const newlyAdded = data.players.filter((p: any) => !existingIds.has(p.id));
            if (newlyAdded.length > 0) {
              soundManager.playChime();
              playersRef.current = [
                ...playersRef.current,
                ...newlyAdded.map((p: any) => ({
                  id: p.id,
                  name: p.name,
                  category: (p.category as Player['category']) || 'B1',
                  avatar: p.avatar || '🚗',
                  score: p.score || 0,
                  streak: 0,
                  connectedAt: Date.now(),
                })),
              ];
              setPlayers(playersRef.current);
            }
          }
        }
      } catch {
        // Ignore network errors in local dev
      }
    }, 1800);

    return () => {
      unsubscribe();
      clearInterval(pollTimer);
    };
  }, [role, pin, questions, currentQuestionIndex]);

  // Cronómetro: arranca SOLO cuando termina la lectura completa (hasta la opción D).
  useEffect(() => {
    if (stage !== 'question') {
      if (timerRef.current) clearInterval(timerRef.current);
      timerRef.current = null;
      timerStartedRef.current = false;
      speechDoneRef.current = null;
      timerGenRef.current += 1;
      isSpeechActiveRef.current = false;
      setIsSpeechActive(false);
      return;
    }

    const currentQ = gameQuestions[currentQuestionIndex];
    const initialTime = currentQ?.timeLimit || 20;
    const gen = ++timerGenRef.current;
    timerStartedRef.current = false;
    setTimeRemaining(initialTime);

    // Notify connected students (pueden ver la pregunta mientras se lee)
    syncBus.send({
      type: 'QUESTION_START',
      pin,
      questionIndex: currentQuestionIndex,
      timeLimit: initialTime,
    });

    const startTimer = () => {
      if (gen !== timerGenRef.current || timerStartedRef.current || stageRef.current !== 'question') return;
      timerStartedRef.current = true;
      speechDoneRef.current = null;

      // Simulate bot answers gradually durante la cuenta regresiva
      const botIds = playersRef.current.filter((p) => p.id.startsWith('bot-')).map((p) => p.id);
      botIds.forEach((botId) => {
        const delay = Math.random() * Math.max(1, initialTime - 4) * 1000 + 2000;
        setTimeout(() => {
          if (gen !== timerGenRef.current) return;
          const shapes: ShapeType[] = ['triangle', 'square', 'circle', 'diamond'];
          const chosenShape: ShapeType =
            Math.random() < 0.75
              ? currentQ.correctShape
              : shapes[Math.floor(Math.random() * shapes.length)];
          syncBus.send({
            type: 'STUDENT_ANSWER',
            pin,
            playerId: botId,
            shape: chosenShape,
            timeMs: Date.now(),
          });
        }, delay);
      });

      timerRef.current = setInterval(() => {
        setTimeRemaining((prev) => {
          if (prev <= 1) {
            if (timerRef.current) clearInterval(timerRef.current);
            handleTimeUp();
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    };

    speechDoneRef.current = startTimer;

    // Watchdog: si la voz se cuelga, se cancela y el timer arranca de todos modos.
    const speechWatchdog = setTimeout(() => {
      if (gen !== timerGenRef.current) return;
      if (isSpeechActiveRef.current) {
        speechManager.cancel();
        isSpeechActiveRef.current = false;
        setIsSpeechActive(false);
      }
      startTimer();
    }, (initialTime + 20) * 1000);

    // Sin voz activa: arranque inmediato; si la lectura tarda en iniciar, respaldo breve.
    let fallback: NodeJS.Timeout | null = null;
    if (!speechManager.isEnabled || !voiceEnabled) {
      startTimer();
    } else if (!isSpeechActiveRef.current) {
      fallback = setTimeout(() => {
        if (gen === timerGenRef.current && !isSpeechActiveRef.current) startTimer();
      }, 1200);
    }

    return () => {
      clearTimeout(speechWatchdog);
      if (fallback) clearTimeout(fallback);
      if (timerRef.current) clearInterval(timerRef.current);
      timerRef.current = null;
      timerStartedRef.current = false;
      speechDoneRef.current = null;
      timerGenRef.current += 1;
    };
  }, [stage, currentQuestionIndex]);

  // When question time runs out
  const handleTimeUp = () => {
    const currentQ = gameQuestions[currentQuestionIndex];
    syncBus.send({
      type: 'QUESTION_TIME_UP',
      pin,
      questionIndex: currentQuestionIndex,
      correctShape: currentQ.correctShape,
    });
    setStage('question-result');
  };

  const handleStartGame = () => {
    if (players.length === 0) return;
    // Avisa de partida nueva: los alumnos reinician su índice aunque vengan de otra partida.
    syncBus.send({ type: 'GAME_STAGE_CHANGE', pin, stage: 'lobby', currentQuestionIndex: 0 });
    // Modo aleatorio: se baraja el orden solo al iniciar, sin tocar el banco editado.
    setGameQuestions(randomMode ? shuffleQuestions(questions) : questions);
    setCurrentQuestionIndex(0);
    // Reset answers
    answeredKeysRef.current.clear();
    playersRef.current = playersRef.current.map((p) => ({ ...p, score: 0, streak: 0, lastAnswer: undefined }));
    setPlayers(playersRef.current);
    playersRef.current.forEach((p) => {
      syncBus.send({
        type: 'PLAYER_STATE',
        pin,
        playerId: p.id,
        score: 0,
        stage: 'question',
        questionIndex: 0,
      });
    });
    setStage('question');
    soundManager.playChime();
  };

  const handleNextQuestion = () => {
    if (currentQuestionIndex + 1 >= gameQuestions.length) {
      setStage('podium');
      const sorted = [...playersRef.current].sort((a, b) => b.score - a.score);
      syncBus.send({
        type: 'GAME_OVER',
        pin,
        podium: sorted.map((p, idx) => ({
          id: p.id,
          name: p.name,
          score: p.score,
          rank: idx + 1,
        })),
      });
    } else {
      // Clear last answers
      answeredKeysRef.current.clear();
      playersRef.current = playersRef.current.map((p) => ({ ...p, lastAnswer: undefined }));
      setPlayers(playersRef.current);
      setCurrentQuestionIndex((prev) => prev + 1);
      setStage('question');
    }
  };

  const handleRestartGame = () => {
    syncBus.send({ type: 'GAME_STAGE_CHANGE', pin, stage: 'lobby', currentQuestionIndex: 0 });
    setGameQuestions(randomMode ? shuffleQuestions(questions) : questions);
    answeredKeysRef.current.clear();
    playersRef.current = playersRef.current.map((p) => ({ ...p, score: 0, streak: 0, lastAnswer: undefined }));
    setPlayers(playersRef.current);
    playersRef.current.forEach((p) => {
      syncBus.send({
        type: 'PLAYER_STATE',
        pin,
        playerId: p.id,
        score: 0,
        stage: 'question',
        questionIndex: 0,
      });
    });
    setCurrentQuestionIndex(0);
    setStage('question');
  };

  const handleBackToLobby = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
    }
    answeredKeysRef.current.clear();
    playersRef.current = playersRef.current.map((p) => ({ ...p, lastAnswer: undefined }));
    setPlayers(playersRef.current);
    setStage('lobby');
    syncBus.send({
      type: 'GAME_STAGE_CHANGE',
      pin,
      stage: 'lobby',
      currentQuestionIndex: 0,
      timeRemaining: 20,
      totalQuestions: gameQuestions.length,
    });
  };

  const totalAnswers = players.filter((p) => p.lastAnswer !== undefined).length;

  return (
    <div className="relative min-h-screen bg-slate-950">
      {role === 'host' && !teacherReady && <TeacherGate onReady={handleTeacherReady} />}

      {/* Top Floating Control Bar for Demo / Role Switching (Only shown on Host or DualView screen) */}
      {(role === 'host' || dualView) && (
        <div className="fixed top-2 right-2 z-50 flex items-center gap-1.5 bg-slate-900/90 backdrop-blur border border-slate-700/80 p-1.5 rounded-2xl shadow-2xl text-xs">
          <button
            onClick={() => {
              setRole('host');
              setDualView(false);
            }}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-xl font-bold transition ${
              role === 'host' && !dualView
                ? 'bg-amber-500 text-slate-950 shadow-md'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
            title="Pantalla Proyector del Profesor"
          >
            <Monitor className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Proyector Host</span>
          </button>

          <button
            onClick={() => {
              setRole('student');
              setDualView(false);
            }}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-xl font-bold transition ${
              role === 'student' && !dualView
                ? 'bg-amber-500 text-slate-950 shadow-md'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
            title="Pantalla Celular del Estudiante"
          >
            <Smartphone className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Celular Alumno</span>
          </button>

          <button
            onClick={() => {
              setRole('host');
              setDualView(!dualView);
            }}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-xl font-bold transition ${
              dualView
                ? 'bg-sky-500 text-slate-950 shadow-md'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
            title="Ver Proyector y Celular Lado a Lado"
          >
            <Columns className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Vista Dual</span>
          </button>
        </div>
      )}

      {/* Main Container */}
      {dualView ? (
        <div className="grid grid-cols-1 xl:grid-cols-12 min-h-screen">
          {/* Host Screen (Left / 8 cols) */}
          <div className="xl:col-span-8 border-r border-slate-800">
            {stage === 'lobby' && (
              <HostLobby
                pin={pin}
                onRegeneratePin={handleRegeneratePin}
                players={players}
                questions={questions}
                onOpenQuestionManager={() => setIsQuestionManagerOpen(true)}
                onStartGame={handleStartGame}
                onAddDemoPlayers={handleAddDemoPlayers}
                onRemovePlayer={handleRemovePlayer}
                onOpenInstallModal={() => setIsInstallModalOpen(true)}
                joinUrl={joinUrl}
                onUpdateBaseUrl={handleUpdateBaseUrl}
                onOpenDualView={() => setDualView(true)}
                onUpdateGlobalTime={handleUpdateGlobalTime}
                randomMode={randomMode}
                onToggleRandomMode={handleToggleRandomMode}
                isMaster={isMaster}
                onOpenSubaccounts={() => setIsSubaccountsOpen(true)}
                voiceEnabled={voiceEnabled}
                onToggleVoice={handleToggleVoice}
              />
            )}
            {stage === 'question' && (
              <HostQuestion
                question={gameQuestions[currentQuestionIndex]}
                questionIndex={currentQuestionIndex}
                totalQuestions={gameQuestions.length}
                timeRemaining={timeRemaining}
                totalAnswers={totalAnswers}
                totalPlayers={players.length}
                onSkipTime={handleTimeUp}
                isSpeechActive={isSpeechActive}
                onSpeechActive={handleSpeechActive}
                voiceEnabled={voiceEnabled}
                onToggleVoice={handleToggleVoice}
                onCancelGame={handleBackToLobby}
                onAddTime={handleAddTime}
              />
            )}
            {stage === 'question-result' && (
              <HostResults
                question={gameQuestions[currentQuestionIndex]}
                questionIndex={currentQuestionIndex}
                totalQuestions={gameQuestions.length}
                players={players}
                onNextQuestion={handleNextQuestion}
                isLastQuestion={currentQuestionIndex + 1 >= gameQuestions.length}
                onCancelGame={handleBackToLobby}
              />
            )}
            {stage === 'podium' && (
              <HostPodium
                players={players}
                onRestart={handleRestartGame}
                onBackToLobby={handleBackToLobby}
              />
            )}
          </div>

          {/* Student Mobile Phone Mockup (Right / 4 cols) */}
          <div className="xl:col-span-4 bg-slate-950 p-4 flex flex-col items-center justify-center border-t xl:border-t-0 border-slate-800">
            <div className="text-center mb-2">
              <span className="text-xs font-bold text-sky-400 tracking-wider uppercase bg-sky-500/10 px-2.5 py-1 rounded-full border border-sky-500/20">
                📱 Simulador Móvil de Alumno
              </span>
            </div>
            <div className="w-full max-w-sm rounded-[40px] border-4 border-slate-700 bg-slate-950 overflow-hidden shadow-2xl p-1 min-h-[640px] flex flex-col">
              <StudentView
                initialPin={pin}
                onOpenInstallModal={() => setIsInstallModalOpen(true)}
              />
            </div>
          </div>
        </div>
      ) : role === 'student' ? (
        <StudentView
          initialPin={paramPin || pin}
          onSwitchToHost={() => setRole('host')}
          onOpenInstallModal={() => setIsInstallModalOpen(true)}
        />
      ) : (
        <>
          {stage === 'lobby' && (
            <HostLobby
              pin={pin}
              onRegeneratePin={handleRegeneratePin}
              players={players}
              questions={questions}
              onOpenQuestionManager={() => setIsQuestionManagerOpen(true)}
              onStartGame={handleStartGame}
              onAddDemoPlayers={handleAddDemoPlayers}
              onRemovePlayer={handleRemovePlayer}
              onOpenInstallModal={() => setIsInstallModalOpen(true)}
              joinUrl={joinUrl}
              onUpdateBaseUrl={handleUpdateBaseUrl}
              onOpenDualView={() => setDualView(true)}
              onUpdateGlobalTime={handleUpdateGlobalTime}
              randomMode={randomMode}
              onToggleRandomMode={handleToggleRandomMode}
                isMaster={isMaster}
                onOpenSubaccounts={() => setIsSubaccountsOpen(true)}
                voiceEnabled={voiceEnabled}
                onToggleVoice={handleToggleVoice}
            />
          )}
          {stage === 'question' && (
            <HostQuestion
              question={gameQuestions[currentQuestionIndex]}
              questionIndex={currentQuestionIndex}
              totalQuestions={gameQuestions.length}
              timeRemaining={timeRemaining}
              totalAnswers={totalAnswers}
              totalPlayers={players.length}
              onSkipTime={handleTimeUp}
              isSpeechActive={isSpeechActive}
              onSpeechActive={handleSpeechActive}
              voiceEnabled={voiceEnabled}
              onToggleVoice={handleToggleVoice}
              onCancelGame={handleBackToLobby}
              onAddTime={handleAddTime}
            />
          )}
          {stage === 'question-result' && (
            <HostResults
              question={gameQuestions[currentQuestionIndex]}
              questionIndex={currentQuestionIndex}
              totalQuestions={gameQuestions.length}
              players={players}
              onNextQuestion={handleNextQuestion}
              isLastQuestion={currentQuestionIndex + 1 >= gameQuestions.length}
              onCancelGame={handleBackToLobby}
            />
          )}
          {stage === 'podium' && (
            <HostPodium
              players={players}
              onRestart={handleRestartGame}
              onBackToLobby={handleBackToLobby}
            />
          )}
        </>
      )}

      {/* QR siempre visible en el proyector (excepto en el lobby, que ya tiene el QR grande) */}
      {(role === 'host' || dualView) && stage !== 'lobby' && (
        <JoinQrBadge url={joinUrl} pin={pin} />
      )}

      <SubaccountsPanel isOpen={isSubaccountsOpen} onClose={() => setIsSubaccountsOpen(false)} />

      {/* Question Bank Manager Modal */}
      <QuestionManagerModal
        isOpen={isQuestionManagerOpen}
        onClose={() => setIsQuestionManagerOpen(false)}
        questions={questions}
        onSaveQuestions={handleSaveQuestions}
      />

      {/* Download and Install PWA Modal */}
      <InstallAppModal
        isOpen={isInstallModalOpen}
        onClose={() => setIsInstallModalOpen(false)}
        onDownloadHtml={handleExportHtml}
        appUrl={typeof window !== 'undefined' ? window.location.href : ''}
      />

      {/* Offline Mode Indicator */}
      <OfflineIndicator />
    </div>
  );
}
