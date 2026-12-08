import React, { useCallback, useEffect, useState } from 'react';
import { Users, X, Plus, Ban, CheckCircle2, RefreshCw, AlertTriangle, Trash2, Eye, EyeOff } from 'lucide-react';

interface Subaccount {
  id: string;
  code: string;
  label: string;
  status: 'active' | 'inactive';
  deviceLimit: number;
  roomIds: string[];
  createdAt: number;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
}

const TOKEN_KEY = 'vial_teacher_token';

export const SubaccountsPanel: React.FC<Props> = ({ isOpen, onClose }) => {
  const [items, setItems] = useState<Subaccount[]>([]);
  const [label, setLabel] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);

  const authHeaders = (): HeadersInit => {
    const token = sessionStorage.getItem(TOKEN_KEY) || '';
    return { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  };

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await fetch('/api/teacher/subaccounts', { headers: authHeaders() });
      if (res.status === 404 || res.headers.get('content-type')?.includes('text/html')) {
        setUnavailable(true);
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error === 'master_required' ? 'Solo la cuenta maestra puede administrar subcuentas.' : 'No se pudo cargar el banco de subcuentas.');
        return;
      }
      setUnavailable(false);
      setItems(data.subaccounts || []);
    } catch {
      setUnavailable(true);
    }
  }, []);

  useEffect(() => {
    if (isOpen) void load();
  }, [isOpen, load]);

  async function action(path: string, method = 'POST', body?: unknown) {
    setBusy(true);
    setError('');
    try {
      const res = await fetch(path, { method, headers: authHeaders(), body: body ? JSON.stringify(body) : undefined });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error === 'email_duplicado' ? 'Ese correo ya está registrado.' : 'La operación fue denegada por el servidor.');
        return;
      }
      await load();
    } catch {
      setError('No se pudo completar la operación.');
    } finally {
      setBusy(false);
    }
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < 8) {
      setError('La contraseña debe tener al menos 8 caracteres.');
      return;
    }
    await action('/api/teacher/subaccounts', 'POST', { label, email, password, deviceLimit: 1 });
    setLabel('');
    setEmail('');
    setPassword('');
  }

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur">
      <div className="bg-slate-900 border border-slate-700 rounded-3xl w-full max-w-2xl max-h-[88vh] flex flex-col shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 p-5">
          <div className="flex items-center gap-2">
            <Users className="w-5 h-5 text-emerald-400" />
            <div>
              <h3 className="text-lg font-black text-white">Subcuentas docentes</h3>
              <p className="text-[11px] text-slate-400">Administradas por la cuenta maestra</p>
            </div>
          </div>
          <button onClick={onClose} className="p-2 rounded-xl bg-slate-800 text-slate-300 hover:text-white" title="Cerrar">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {unavailable && (
            <div className="flex gap-2 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              Esta función requiere el backend con autenticación. En el despliegue estático no hay servidor que administre subcuentas.
            </div>
          )}

          <form onSubmit={create} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Nombre del instructor"
              className="rounded-xl bg-slate-950 border border-slate-700 p-2.5 text-xs text-white"
              required
            />
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="correo@cea.edu.co"
              className="rounded-xl bg-slate-950 border border-slate-700 p-2.5 text-xs text-white"
              required
            />
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Contraseña (mín. 8)"
                className="w-full rounded-xl bg-slate-950 border border-slate-700 p-2.5 pr-10 text-xs text-white"
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-white"
                title={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <button
              disabled={busy}
              className="sm:col-span-3 flex items-center justify-center gap-2 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs disabled:opacity-50"
            >
              <Plus className="w-4 h-4" /> Crear subcuenta
            </button>
          </form>

          {error && <p className="text-xs text-red-300 text-center">{error}</p>}

          <div className="space-y-2">
            {items.length === 0 ? (
              <p className="text-sm text-slate-500 text-center py-6">No hay subcuentas creadas.</p>
            ) : (
              items.map((s) => (
                <div key={s.id} className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-white truncate">{s.label}</p>
                      <p className="text-[11px] font-mono text-emerald-300">{s.code}</p>
                    </div>
                    <span className={`text-[10px] font-black px-2 py-1 rounded-full border ${
                      s.status === 'active'
                        ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
                        : 'text-red-300 bg-red-500/10 border-red-500/30'
                    }`}>
                      {s.status === 'active' ? 'ACTIVA' : 'INACTIVA'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      disabled={busy}
                      onClick={() => void action(`/api/teacher/subaccounts/${s.id}/${s.status === 'active' ? 'deactivate' : 'activate'}`)}
                      className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold border ${
                        s.status === 'active'
                          ? 'bg-red-950/50 text-red-300 border-red-800/60'
                          : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/40'
                      }`}
                    >
                      {s.status === 'active' ? <Ban className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                      {s.status === 'active' ? 'Desactivar' : 'Activar'}
                    </button>
                    <button
                      disabled={busy}
                      onClick={() => void action(`/api/teacher/subaccounts/${s.id}/code`)}
                      className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-slate-800 text-slate-200 border border-slate-700"
                    >
                      <RefreshCw className="w-3.5 h-3.5" /> Nuevo código
                    </button>
                    <span className="text-[10px] text-slate-500">Dispositivos: {s.deviceLimit}</span>
                    <button
                      disabled={busy}
                      onClick={() => setConfirming(s.id)}
                      className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-red-950/40 text-red-300 border border-red-800/50 ml-auto"
                      title="Eliminar subcuenta"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Eliminar
                    </button>
                  </div>

                  {confirming === s.id && (
                    <div className="flex items-center justify-between gap-2 p-2 rounded-lg bg-red-950/50 border border-red-700/50">
                      <span className="text-[11px] text-red-200">¿Eliminar «{s.label}»? Se cerrarán sus sesiones.</span>
                      <div className="flex gap-1.5 shrink-0">
                        <button
                          disabled={busy}
                          onClick={() => { setConfirming(null); void action(`/api/teacher/subaccounts/${s.id}`, 'DELETE'); }}
                          className="px-2 py-1 rounded-lg bg-red-600 text-white text-[11px] font-black"
                        >
                          Confirmar
                        </button>
                        <button
                          onClick={() => setConfirming(null)}
                          className="px-2 py-1 rounded-lg bg-slate-700 text-slate-200 text-[11px] font-bold"
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
