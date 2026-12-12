import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Un service worker residual de versiones anteriores servía el SPA para /api/tts
// e impedía reproducir la voz (y podía interceptar las peticiones de audio).
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then((regs) => {
    regs.forEach((reg) => void reg.unregister());
  }).catch(() => {
    // Sin service workers: nada que limpiar.
  });
}

createRoot(document.getElementById('root')!).render(<App />);
