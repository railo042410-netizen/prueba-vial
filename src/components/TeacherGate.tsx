import React, { useEffect, useState } from 'react';
import { ShieldCheck, LockKeyhole, AlertTriangle, Eye, EyeOff, KeyRound } from 'lucide-react';
import { sha256Hex } from '../utils/teacherSecurity';
import { setTeacherSessionToken } from '../utils/syncChannel';

interface Props {
  onReady: () => void;
}

const LOCAL_HASH_KEY = 'vial_teacher_local_hash';
const TOKEN_KEY = 'vial_teacher_token';

export const TeacherGate: React.FC<Props> = ({ onReady }) => {
  const [mode, setMode] = useState<'detecting' | 'backend' | 'static'>('detecting');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [subCode, setSubCode] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showCode, setShowCode] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch('/api/teacher/me');
        const type = res.headers.get('content-type') || '';
        const data = type.includes('application/json') ? await res.json() : null;
        if (data && 'error' in data) {
          setMode('backend');
          const saved = sessionStorage.getItem(TOKEN_KEY);
          if (saved) {
            const check = await fetch('/api/teacher/me', { headers: { Authorization: `Bearer ${saved}` } });
            if (check.ok) {
              setTeacherSessionToken(saved);
              onReady();
            } else {
              sessionStorage.removeItem(TOKEN_KEY);
            }
          }
          return;
        }
      } catch {
        // Sin backend (despliegue estático)
      }
      setMode('static');
      if (localStorage.getItem(LOCAL_HASH_KEY)) onReady();
    })();
  }, [onReady]);

  async function login(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await fetch('/api/teacher/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, subaccountCode: subCode }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(
          data.error === 'rate_limited'
            ? 'Demasiados intentos. Espera unos minutos.'
            : data.error === 'subaccount_code_required'
            ? 'Ingresa el código de subcuenta que te entregó la cuenta maestra.'
            : data.error === 'invalid_subaccount_code'
            ? 'El código de subcuenta no es correcto.'
            : data.error === 'subaccount_inactive'
            ? 'La cuenta maestra desactivó esta subcuenta.'
            : 'Credenciales inválidas o rol no autorizado.'
        );
        return;
      }
      sessionStorage.setItem(TOKEN_KEY, data.token);
      setTeacherSessionToken(data.token);
      onReady();
    } catch {
      setError('No se pudo verificar la identidad del docente.');
    } finally {
      setBusy(false);
    }
  }

  async function unlockLocal(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (code.length < 6) {
      setError('El código docente debe tener al menos 6 caracteres.');
      return;
    }
    const hash = await sha256Hex(code);
    const saved = localStorage.getItem(LOCAL_HASH_KEY);
    if (saved && saved !== hash) {
      setError('Código incorrecto.');
      return;
    }
    if (!saved) localStorage.setItem(LOCAL_HASH_KEY, hash);
    onReady();
  }

  if (mode === 'detecting') {
    return <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950 text-slate-300">Verificando seguridad…</div>;
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-950/95 backdrop-blur">
      <div className="w-full max-w-md bg-slate-900 border border-emerald-500/30 rounded-3xl p-6 shadow-2xl space-y-5">
        <div className="flex items-center gap-3">
          <div className="p-3 rounded-2xl bg-emerald-500/15 text-emerald-300">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-lg font-black text-white">Acceso docente</h2>
            <p className="text-xs text-slate-400">Compliance Gate · rol profesor</p>
          </div>
        </div>

        {mode === 'backend' ? (
          <form onSubmit={login} className="space-y-3">
            <label className="text-[11px] font-bold uppercase text-slate-400 block">Correo institucional</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-xl bg-slate-950 border border-slate-700 p-3 text-sm text-white"
              placeholder="docente@cea.edu.co"
              required
            />
            <label className="text-[11px] font-bold uppercase text-slate-400 block">Contraseña</label>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl bg-slate-950 border border-slate-700 p-3 pr-12 text-sm text-white"
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
                title={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <label className="text-[11px] font-bold uppercase text-slate-400 block">
              Código de subcuenta <span className="normal-case font-normal text-slate-500">(solo instructores)</span>
            </label>
            <div className="relative">
              <KeyRound className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-emerald-400" />
              <input
                type="text"
                value={subCode}
                onChange={(e) => setSubCode(e.target.value.toUpperCase())}
                className="w-full rounded-xl bg-slate-950 border border-slate-700 p-3 pl-10 text-sm text-white font-mono uppercase"
                placeholder="SUB-XXXX-XXXX"
                maxLength={16}
              />
            </div>
            <p className="text-[10px] text-slate-500">
              La cuenta maestra no necesita código. Si eres instructor, pídeselo al administrador.
            </p>
            <button
              disabled={busy}
              className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm disabled:opacity-50"
            >
              {busy ? 'Verificando…' : 'Entrar como profesor'}
            </button>
          </form>
        ) : (
          <form onSubmit={unlockLocal} className="space-y-3">
            <div className="flex gap-2 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-[11px]">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>Despliegue estático: no hay servidor que valide credenciales. Este código solo bloquea la interfaz local; la autenticación real requiere backend.</span>
            </div>
            <label className="text-[11px] font-bold uppercase text-slate-400 block">Código docente local</label>
            <div className="relative">
              <input
                type={showCode ? 'text' : 'password'}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                className="w-full rounded-xl bg-slate-950 border border-slate-700 p-3 pr-12 text-sm text-white"
                placeholder="Mínimo 6 caracteres"
                required
              />
              <button
                type="button"
                onClick={() => setShowCode((v) => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
                title={showCode ? 'Ocultar código' : 'Mostrar código'}
                aria-label={showCode ? 'Ocultar código' : 'Mostrar código'}
              >
                {showCode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <button className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm flex items-center justify-center gap-2">
              <LockKeyhole className="w-4 h-4" /> Desbloquear proyector
            </button>
          </form>
        )}

        {error && <p className="text-xs text-red-300 text-center">{error}</p>}
      </div>
    </div>
  );
};
