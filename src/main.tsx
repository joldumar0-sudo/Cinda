import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './app/App.tsx';
import './index.css';

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  registerSW({
    immediate: true,
    onOfflineReady() {
      // Service worker cached essential resources for offline operation
    },
  });
}

createRoot(document.getElementById('root')!).render(<App />);
