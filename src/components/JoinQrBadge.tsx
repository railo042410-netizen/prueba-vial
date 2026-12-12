import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';

interface Props {
  url: string;
  pin: string;
}

// QR compacto y siempre visible en la pantalla del proyector: permite que un
// participante que salió vuelva a entrar con su puntaje acumulado.
export const JoinQrBadge: React.FC<Props> = ({ url, pin }) => {
  const [dataUrl, setDataUrl] = useState('');

  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(url, { width: 176, margin: 1, errorCorrectionLevel: 'M' })
      .then((data) => { if (!cancelled) setDataUrl(data); })
      .catch(() => { /* el fallback visual se muestra abajo */ });
    return () => { cancelled = true; };
  }, [url]);

  const fallback = `https://api.qrserver.com/v1/create-qr-code/?size=176x176&margin=1&data=${encodeURIComponent(url)}`;
  const formattedPin = pin.slice(0, 3) + ' ' + pin.slice(3);

  return (
    <div className="fixed bottom-3 right-3 z-40 pointer-events-none flex items-center gap-2 rounded-2xl border border-emerald-500/40 bg-slate-950/90 p-2 shadow-2xl backdrop-blur">
      <img
        src={dataUrl || fallback}
        alt="QR para entrar o volver a la clase"
        className="h-16 w-16 shrink-0 rounded-lg bg-white p-1"
      />
      <div className="pr-1 text-left">
        <p className="text-[10px] font-black uppercase tracking-wide text-emerald-300">
          Escanea para volver
        </p>
        <p className="font-mono text-sm font-black text-white">{formattedPin}</p>
        <p className="text-[9px] text-slate-400">Conserva tu puntaje</p>
      </div>
    </div>
  );
};
