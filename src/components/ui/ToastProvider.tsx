import React, {createContext, useCallback, useContext, useState} from 'react';
import {AlertCircle, CheckCircle2, Info, X} from 'lucide-react';
import {generateUUID} from '../../utils/identifiers';

type ToastVariant = 'success' | 'error' | 'info';

interface ToastItem {
  id: string;
  variant: ToastVariant;
  message: string;
}

interface ToastContextValue {
  showToast: (message: string, variant?: ToastVariant) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({children}: {children: React.ReactNode}) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const showToast = useCallback((message: string, variant: ToastVariant = 'success') => {
    const id = generateUUID();
    setToasts((prev) => [...prev.slice(-3), {id, variant, message}]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const dismiss = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  return (
    <ToastContext.Provider value={{showToast}}>
      {children}
      <div
        aria-live="polite"
        className="no-print fixed bottom-20 md:bottom-6 right-4 left-4 md:left-auto z-[70] flex flex-col gap-2 md:w-96 pointer-events-none"
      >
        {toasts.map((t) => {
          const styles =
            t.variant === 'error'
              ? 'bg-red-700 text-white border-red-800'
              : t.variant === 'info'
                ? 'bg-slate-900 text-white border-slate-800'
                : 'bg-emerald-700 text-white border-emerald-800';
          const Icon =
            t.variant === 'error'
              ? AlertCircle
              : t.variant === 'info'
                ? Info
                : CheckCircle2;
          return (
            <div
              key={t.id}
              className={`pointer-events-auto flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm font-medium shadow-lg ${styles}`}
            >
              <div className="flex items-center gap-2.5">
                <Icon className="h-5 w-5 shrink-0" />
                <span>{t.message}</span>
              </div>
              <button
                type="button"
                onClick={() => dismiss(t.id)}
                className="p-1 rounded-lg hover:bg-white/10 min-h-[32px] min-w-[32px] flex items-center justify-center"
                aria-label="Fechar aviso"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}
