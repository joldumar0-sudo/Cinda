import React, {useEffect, useRef, useState} from 'react';
import {Camera, Keyboard} from 'lucide-react';
import {Modal} from '../../components/ui/Modal';

interface BarcodeScannerModalProps {
  open: boolean;
  onClose: () => void;
  onCodeDetected: (code: string) => void;
}

interface BarcodeDetectorInstance {
  detect: (source: ImageBitmapSource) => Promise<Array<{rawValue: string}>>;
}

declare global {
  interface Window {
    BarcodeDetector?: new (options?: {formats: string[]}) => BarcodeDetectorInstance;
  }
}

export function BarcodeScannerModal({
  open,
  onClose,
  onCodeDetected,
}: BarcodeScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [manualCode, setManualCode] = useState('');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [detectorSupported] = useState(
    () => typeof window !== 'undefined' && 'BarcodeDetector' in window
  );

  useEffect(() => {
    if (!open) return;

    let stream: MediaStream | null = null;
    let rafId = 0;
    let active = true;

    async function startCamera() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('Câmara não disponível neste navegador. Use a introdução manual abaixo.');
        return;
      }

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {facingMode: 'environment'},
          audio: false,
        });
        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }

        if (window.BarcodeDetector) {
          const detector = new window.BarcodeDetector({
            formats: ['ean_13', 'ean_8', 'code_128', 'code_39', 'upc_a', 'upc_e', 'qr_code'],
          });

          const scanLoop = async () => {
            if (!active || !videoRef.current) return;
            try {
              if (videoRef.current.readyState >= 2) {
                const barcodes = await detector.detect(videoRef.current);
                if (barcodes.length > 0 && barcodes[0].rawValue) {
                  onCodeDetected(barcodes[0].rawValue.trim());
                  onClose();
                  return;
                }
              }
            } catch {
              // Ignore single-frame detection errors
            }
            rafId = requestAnimationFrame(scanLoop);
          };
          rafId = requestAnimationFrame(scanLoop);
        } else {
          setCameraError(
            'Leitura automática pela câmara não suportada neste dispositivo. Introduza o código manualmente.'
          );
        }
      } catch {
        setCameraError(
          'Não foi possível aceder à câmara. Verifique as permissões ou introduza o código manualmente.'
        );
      }
    }

    startCamera();

    return () => {
      active = false;
      if (rafId) cancelAnimationFrame(rafId);
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
    };
  }, [open, onClose, onCodeDetected]);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCode.trim()) return;
    onCodeDetected(manualCode.trim());
    setManualCode('');
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Leitor de Código de Barras"
      subtitle="Aponte a câmara para o código de barras ou escreva manualmente"
      size="md"
    >
      <div className="space-y-4">
        <div className="relative rounded-xl overflow-hidden bg-slate-900 aspect-video flex items-center justify-center border border-slate-200">
          <video
            ref={videoRef}
            playsInline
            muted
            className="w-full h-full object-cover"
          />
          {!detectorSupported && !cameraError && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-900/75 text-white p-4 text-center">
              <Camera className="h-8 w-8 mb-2 text-emerald-400" />
              <p className="text-sm font-medium">
                Leitura automática indisponível neste navegador
              </p>
            </div>
          )}
          {cameraError && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-900/85 text-white p-4 text-center">
              <Camera className="h-8 w-8 mb-2 text-slate-400" />
              <p className="text-xs text-slate-200 max-w-xs">{cameraError}</p>
            </div>
          )}
        </div>

        <form onSubmit={handleManualSubmit} className="space-y-2">
          <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
            <Keyboard className="h-3.5 w-3.5" />
            <span>Introdução manual de código ou código de barras</span>
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value)}
              placeholder="Ex.: 6001001000011 ou PRD-0001"
              className="flex-1 min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm font-mono-num focus:outline-none focus:ring-2 focus:ring-emerald-600"
              autoFocus
            />
            <button
              type="submit"
              className="min-h-[44px] px-5 rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800"
            >
              Procurar
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
