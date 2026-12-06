import React, { useEffect, useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import { AuditEntry, readAudit, verifyAuditChain } from '../utils/security';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  pin: string;
}

export const AuditPanel: React.FC<Props> = ({ isOpen, onClose, pin }) => {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [chainOk, setChainOk] = useState(true);

  useEffect(() => {
    if (!isOpen) return;
    void (async () => {
      setEntries([...readAudit(pin)].reverse());
      setChainOk(await verifyAuditChain(pin));
    })();
  }, [isOpen, pin]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
      <div className="bg-slate-900 border border-slate-700 rounded-3xl w-full max-w-2xl max-h-[85vh] flex flex-col shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 p-5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-emerald-400" />
            <div>
              <h3 className="text-lg font-black text-white">Auditoría de la sesión</h3>
              <p className="text-[11px] text-slate-400">Solo visible para la cuenta maestra (host)</p>
            </div>
          </div>
          <button onClick={onClose} className="p-2 rounded-xl bg-slate-800 text-slate-300 hover:text-white" title="Cerrar">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pt-3">
          <span
            className={`inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1 rounded-full border ${
              chainOk
                ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
                : 'text-red-300 bg-red-500/10 border-red-500/30'
            }`}
          >
            {chainOk ? '✓ Cadena de integridad válida' : '✗ Cadena de integridad rota'}
          </span>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-2">
          {entries.length === 0 ? (
            <p className="text-sm text-slate-500 text-center py-8">Aún no hay eventos registrados.</p>
          ) : (
            entries.map((e) => (
              <div key={e.id} className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-bold text-amber-300">{e.action}</span>
                  <span className="text-slate-500 font-mono">
                    {new Date(e.at).toLocaleString('es-CO')}
                  </span>
                </div>
                <p className="text-slate-300 mt-1">{e.detail || '—'}</p>
                <p className="text-[10px] text-slate-500 font-mono mt-1 truncate">
                 .sub: {e.subId.slice(0, 14)} · disp: {e.deviceId.slice(0, 8) || 'local'} · hash: {e.hash.slice(0, 12)}
                </p>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
