import React, {useState} from 'react';
import {Download} from 'lucide-react';
import {usePWAInstall} from '../../hooks/usePWAInstall';
import {Modal} from './Modal';

export const PWAInstallButton: React.FC<{compact?: boolean}> = ({compact = false}) => {
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className={`flex items-center justify-center gap-2 rounded-xl bg-emerald-700 text-white font-semibold hover:bg-emerald-800 transition-colors whitespace-nowrap shrink-0 ${
          compact ? 'min-h-[40px] px-3 text-xs' : 'min-h-[44px] px-4 py-2 text-sm w-full'
        }`}
      >
        <Download className="h-4 w-4 shrink-0" />
        <span>Instalar Aplicação</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2 min-h-[40px] text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
        >
          <Download className="h-4 w-4 shrink-0" />
          <span>Instalar no iOS</span>
        </button>

        <Modal
          open={showIOSGuide}
          onClose={() => setShowIOSGuide(false)}
          title="Instalar no iPhone / iPad"
          size="sm"
        >
          <ol className="space-y-3 text-sm text-slate-700 list-decimal pl-5">
            <li>Toque no botão <strong>Partilhar</strong> na barra inferior ou superior do Safari.</li>
            <li>Deslize para baixo e toque em <strong>Adicionar ao Ecrã Principal</strong>.</li>
            <li>Confirme o nome <strong>MerceariaPOS</strong> e toque em <strong>Adicionar</strong>.</li>
          </ol>
          <button
            type="button"
            onClick={() => setShowIOSGuide(false)}
            className="mt-5 w-full min-h-[44px] rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800"
          >
            Entendido
          </button>
        </Modal>
      </>
    );
  }

  return null;
};
