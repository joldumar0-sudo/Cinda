import React from 'react';
import {Printer} from 'lucide-react';
import {Modal} from '../../components/ui/Modal';
import {PaymentMethod} from '../../types/enums';
import type {Payment, Sale, SaleItem, StoreSettings, TenantProfile} from '../../types/models';
import {formatMT} from '../../utils/currency';
import {formatDateTimeMZ} from '../../utils/dates';

interface ReceiptModalProps {
  open: boolean;
  onClose: () => void;
  sale: Sale | null;
  items: SaleItem[];
  payments: Payment[];
  settings: StoreSettings;
  tenant?: TenantProfile;
}

const METHOD_LABELS: Record<PaymentMethod, string> = {
  [PaymentMethod.DINHEIRO]: 'Dinheiro',
  [PaymentMethod.MPESA]: 'M-Pesa',
  [PaymentMethod.EMOLA]: 'e-Mola',
  [PaymentMethod.CARTAO]: 'Cartão',
  [PaymentMethod.MISTO]: 'Pagamento Misto',
  [PaymentMethod.CREDITO]: 'Crédito / Fiado',
};

export function ReceiptModal({
  open,
  onClose,
  sale,
  items,
  payments,
  settings,
  tenant,
}: ReceiptModalProps) {
  if (!sale) return null;

  const totalTendered = payments.reduce((acc, p) => acc + p.tenderedCents, 0);
  const storeTitle = tenant?.commercialName || settings.storeName;
  const legalName =
    tenant?.legalName && tenant.legalName !== storeTitle ? tenant.legalName : '';
  const address = tenant?.address || settings.address;
  const phone = tenant?.phone || settings.phone;
  const nuit = tenant?.nuit || settings.nuit;
  const logoDataUrl = tenant?.logoDataUrl || settings.logoDataUrl;
  const headerMsg = tenant?.receiptHeaderMessage || '';
  const footerMsg = tenant?.receiptFooterMessage || settings.receiptFooterMessage;
  const printFormat = tenant?.printConfig || settings.printerWidth || '80mm';

  const printWidthClass =
    printFormat === '58mm'
      ? 'thermal-receipt thermal-receipt-58mm'
      : printFormat === 'A4'
        ? 'thermal-receipt receipt-a4'
        : 'thermal-receipt';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Recibo ${sale.saleNumber}`}
      subtitle={`Formato: ${printFormat} · Pronto para impressão (offline)`}
      size="sm"
    >
      <div className="space-y-4">
        <div
          id="printable-receipt"
          className={`${printWidthClass} bg-white border border-slate-200 rounded-xl p-4 text-slate-900 font-mono-num text-xs leading-relaxed`}
        >
          <div className="text-center border-b border-dashed border-slate-300 pb-3 mb-3 space-y-0.5">
            {logoDataUrl && (
              <img
                src={logoDataUrl}
                alt={storeTitle}
                referrerPolicy="no-referrer"
                className="h-10 w-10 mx-auto mb-1.5 rounded-lg object-cover border border-slate-200 grayscale contrast-125"
              />
            )}
            <p className="text-sm font-bold uppercase">{storeTitle}</p>
            {legalName && <p className="text-[11px] text-slate-700">{legalName}</p>}
            {address && <p>{address}</p>}
            {phone && <p>Tel: {phone}</p>}
            {nuit && <p>NUIT: {nuit}</p>}
            {headerMsg && <p className="pt-1 text-[11px] font-medium">{headerMsg}</p>}
          </div>

          <div className="space-y-0.5 border-b border-dashed border-slate-300 pb-2.5 mb-2.5">
            <div className="flex justify-between">
              <span>Recibo:</span>
              <span className="font-semibold">{sale.saleNumber}</span>
            </div>
            <div className="flex justify-between">
              <span>Data:</span>
              <span>{formatDateTimeMZ(sale.createdAt)}</span>
            </div>
            <div className="flex justify-between">
              <span>Vendedor(a):</span>
              <span>{sale.userName}</span>
            </div>
            {sale.customerName && (
              <div className="flex justify-between">
                <span>Cliente:</span>
                <span>{sale.customerName}</span>
              </div>
            )}
          </div>

          <div className="border-b border-dashed border-slate-300 pb-2.5 mb-2.5">
            <div className="flex justify-between font-semibold border-b border-slate-200 pb-1 mb-1">
              <span>Artigo</span>
              <span>Total</span>
            </div>
            <div className="space-y-1.5">
              {items.map((item) => (
                <div key={item.id}>
                  <div className="font-medium">{item.productName}</div>
                  <div className="flex justify-between text-slate-600">
                    <span>
                      {item.quantity} {item.unit} × {formatMT(item.unitPriceCents)}
                    </span>
                    <span className="text-slate-900 font-medium">
                      {formatMT(item.subtotalCents)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-1 border-b border-dashed border-slate-300 pb-2.5 mb-2.5">
            <div className="flex justify-between">
              <span>Subtotal:</span>
              <span>{formatMT(sale.subtotalCents)}</span>
            </div>
            {sale.discountCents > 0 && (
              <>
                <div className="flex justify-between">
                  <span>Desconto:</span>
                  <span>-{formatMT(sale.discountCents)}</span>
                </div>
                {sale.discountAuthorizedByName && (
                  <div className="flex justify-between text-[10px] text-slate-500">
                    <span>Aut. desconto:</span>
                    <span>{sale.discountAuthorizedByName}</span>
                  </div>
                )}
              </>
            )}
            <div className="flex justify-between text-sm font-bold pt-1">
              <span>TOTAL:</span>
              <span>{formatMT(sale.totalCents)}</span>
            </div>
          </div>

          <div className="space-y-1 border-b border-dashed border-slate-300 pb-2.5 mb-2.5">
            <div className="flex justify-between">
              <span>Método:</span>
              <span>{METHOD_LABELS[sale.paymentMethod]}</span>
            </div>
            {payments.map((p) => (
              <div key={p.id} className="flex justify-between text-slate-600">
                <span>{METHOD_LABELS[p.method]}:</span>
                <span>{formatMT(p.tenderedCents)}</span>
              </div>
            ))}
            <div className="flex justify-between">
              <span>Valor recebido:</span>
              <span>{formatMT(totalTendered)}</span>
            </div>
            {sale.changeCents > 0 && (
              <div className="flex justify-between font-bold">
                <span>Troco:</span>
                <span>{formatMT(sale.changeCents)}</span>
              </div>
            )}
            {sale.debtCents > 0 && (
              <div className="flex justify-between font-bold text-amber-800">
                <span>Saldo devedor (Fiado):</span>
                <span>{formatMT(sale.debtCents)}</span>
              </div>
            )}
          </div>

          <div className="text-center text-[11px] text-slate-600 pt-1">
            <p>{footerMsg}</p>
          </div>
        </div>

        <div className="no-print flex gap-2.5">
          <button
            type="button"
            onClick={() => window.print()}
            className="flex-1 min-h-[46px] rounded-xl bg-emerald-700 text-white font-semibold text-sm hover:bg-emerald-800 flex items-center justify-center gap-2"
          >
            <Printer className="h-4 w-4" />
            <span>Imprimir Recibo</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[46px] px-4 rounded-xl border border-slate-300 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Fechar
          </button>
        </div>
      </div>
    </Modal>
  );
}
