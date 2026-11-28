import React, {useEffect, useState} from 'react';
import {useLiveQuery} from 'dexie-react-hooks';
import {
  AlertTriangle,
  Archive,
  BellRing,
  Cloud,
  DatabaseBackup,
  Download,
  History,
  Lock,
  Upload,
} from 'lucide-react';
import {ConfirmDialog} from '../../components/ui/ConfirmDialog';
import {Modal} from '../../components/ui/Modal';
import {useToast} from '../../components/ui/ToastProvider';
import {db} from '../../database/db';
import {
  createLocalBackupSnapshot,
  downloadBackupRecord,
  exportBackupZipFile,
  exportManualBackupFile,
  extractBackupJsonFromZip,
  getLocalBackupPolicy,
  isEncryptedBackupJson,
  restoreFromBackupEnvelope,
  saveLocalBackupPolicy,
  uploadBackupToCloud,
  validateBackupFileContent,
  type BackupEnvelope,
  type BackupSummaryPreview,
} from '../../services/backup.service';
import {getTenantDeviceHeaders} from '../../services/sync.service';
import type {
  BackupRecordType,
  LocalBackupPolicy,
  StoreSettings,
  User,
} from '../../types/models';
import {formatDateTimeMZ} from '../../utils/dates';
import {belongsToTenant, resolveTenantId} from '../../utils/tenantScope';

interface BackupPageProps {
  user: User;
  settings: StoreSettings;
  onAfterRestore: () => void;
}

const BACKUP_TYPE_LABELS: Record<BackupRecordType, string> = {
  AUTO: 'Incremental (5m/Auto)',
  MANUAL: 'Manual',
  PRE_RESTAURE: 'Pré-Restauro',
  FECHO_CAIXA: 'Fecho de Caixa',
  PRE_ACTUALIZACAO: 'Pré-Actualização',
  CRITICO: 'Crítico',
  DIARIO: 'Diário (21:00)',
  SEMANAL: 'Semanal',
};

export function BackupPage({user, settings, onAfterRestore}: BackupPageProps) {
  const {showToast} = useToast();
  const tenantId = resolveTenantId(user);

  const backups = useLiveQuery(
    async () => {
      const all = await db.backups.orderBy('createdAt').reverse().toArray();
      return all.filter((b) => belongsToTenant(b, tenantId));
    },
    [tenantId]
  );

  const [exportPassword, setExportPassword] = useState('');
  const [pendingEncryptedRaw, setPendingEncryptedRaw] = useState<string | null>(null);
  const [decryptPassword, setDecryptPassword] = useState('');
  const [decrypting, setDecrypting] = useState(false);

  const [pendingRestore, setPendingRestore] = useState<{
    envelope: BackupEnvelope;
    preview: BackupSummaryPreview;
  } | null>(null);
  const [crossTenantConfirmed, setCrossTenantConfirmed] = useState(false);
  const [crossTenantPin, setCrossTenantPin] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);

  // Scheduled policy & cloud backups state
  const [policy, setPolicy] = useState<LocalBackupPolicy | null>(null);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [cloudBackups, setCloudBackups] = useState<
    Array<{
      id: string;
      type: string;
      sizeBytes: number;
      summary: string;
      createdAt: string;
    }>
  >([]);
  const [sendingTestAlert, setSendingTestAlert] = useState(false);

  useEffect(() => {
    let active = true;
    getLocalBackupPolicy(tenantId).then((p) => {
      if (active) setPolicy(p);
    });
    getTenantDeviceHeaders(tenantId)
      .then((headers) => {
        if (!headers['x-device-token']) return {backups: []};
        return fetch(`/api/backups?tenantId=${encodeURIComponent(tenantId)}`, {headers}).then((r) =>
          r.ok ? r.json() : {backups: []}
        );
      })
      .then((d: {backups?: any[]}) => {
        if (active) setCloudBackups(d.backups || []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [tenantId]);

  const isCrossTenantBackup = Boolean(
    pendingRestore?.envelope.tenantId &&
      pendingRestore.envelope.tenantId !== tenantId
  );

  const handleManualSnapshot = async () => {
    try {
      const record = await createLocalBackupSnapshot('MANUAL', user, tenantId);
      const uploaded = await uploadBackupToCloud(record, tenantId).catch(() => false);
      if (uploaded) {
        const headers = await getTenantDeviceHeaders(tenantId);
        const res = await fetch(`/api/backups?tenantId=${encodeURIComponent(tenantId)}`, {headers});
        if (res.ok) {
          const data = (await res.json()) as {backups?: any[]};
          setCloudBackups(data.backups || []);
        }
        showToast('Snapshot guardado localmente e enviado para a nuvem.', 'success');
      } else {
        showToast('Snapshot local guardado em IndexedDB.', 'success');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao criar snapshot.', 'error');
    }
  };

  const handleExportJson = async () => {
    const cleanPass = exportPassword.trim();
    if (cleanPass.length > 0 && cleanPass.length < 4) {
      showToast('A palavra-passe opcional deve ter pelo menos 4 caracteres.', 'error');
      return;
    }
    try {
      await exportManualBackupFile(user, cleanPass || undefined);
      setExportPassword('');
      showToast(
        cleanPass
          ? 'Ficheiro de backup encriptado exportado com sucesso.'
          : 'Ficheiro de backup JSON exportado com sucesso.',
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao exportar backup.', 'error');
    }
  };

  const handleExportZip = async () => {
    const cleanPass = exportPassword.trim();
    if (cleanPass.length > 0 && cleanPass.length < 4) {
      showToast('A palavra-passe opcional deve ter pelo menos 4 caracteres.', 'error');
      return;
    }
    try {
      await exportBackupZipFile(user, cleanPass || undefined);
      setExportPassword('');
      showToast('Pacote ZIP de segurança exportado com manifesto e checksum SHA-256.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao exportar ZIP.', 'error');
    }
  };

  const handleSelectBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setCrossTenantConfirmed(false);
      setCrossTenantPin('');
      const isZip = file.name.toLowerCase().endsWith('.zip');
      const raw = isZip
        ? await extractBackupJsonFromZip(await file.arrayBuffer())
        : await file.text();

      if (isEncryptedBackupJson(raw)) {
        setPendingEncryptedRaw(raw);
        setDecryptPassword('');
        setPendingRestore(null);
        e.target.value = '';
        return;
      }
      const res = await validateBackupFileContent(raw);
      setPendingRestore(res);
    } catch (err) {
      setPendingRestore(null);
      showToast(
        err instanceof Error ? err.message : 'Ficheiro de backup inválido.',
        'error'
      );
    } finally {
      e.target.value = '';
    }
  };

  const handleDecryptSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingEncryptedRaw) return;
    setDecrypting(true);
    try {
      const res = await validateBackupFileContent(pendingEncryptedRaw, decryptPassword);
      setPendingRestore(res);
      setCrossTenantConfirmed(false);
      setCrossTenantPin('');
      setPendingEncryptedRaw(null);
      setDecryptPassword('');
      showToast('Backup desencriptado e verificado com sucesso.', 'success');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Não foi possível desencriptar o backup.',
        'error'
      );
    } finally {
      setDecrypting(false);
    }
  };

  const handleOpenRestoreConfirm = () => {
    if (isCrossTenantBackup) {
      if (!crossTenantConfirmed) {
        showToast(
          'Confirme que pretende importar dados de outra empresa para a mercearia actual.',
          'error'
        );
        return;
      }
      if (!/^\d{4,8}$/.test(crossTenantPin)) {
        showToast('Introduza o PIN da Proprietária para autorizar o restauro cruzado.', 'error');
        return;
      }
    }
    setConfirmOpen(true);
  };

  const handleConfirmRestore = async () => {
    if (!pendingRestore) return;
    setRestoring(true);
    try {
      await restoreFromBackupEnvelope(
        user,
        pendingRestore.envelope,
        isCrossTenantBackup
          ? {
              allowCrossTenant: true,
              crossTenantAuthorizationPin: crossTenantPin,
            }
          : undefined
      );
      showToast('Base de dados restaurada com sucesso!', 'success');
      setPendingRestore(null);
      setCrossTenantConfirmed(false);
      setCrossTenantPin('');
      setConfirmOpen(false);
      onAfterRestore();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao restaurar dados.', 'error');
    } finally {
      setRestoring(false);
    }
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!policy) return;
    setSavingPolicy(true);
    try {
      const saved = await saveLocalBackupPolicy(policy);
      setPolicy(saved);
      showToast('Agenda automática e notificações guardadas.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao guardar agenda.', 'error');
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleTestEmailAlert = async () => {
    if (!policy?.notifyEmail.trim()) {
      showToast('Indique um email de notificação primeiro.', 'error');
      return;
    }
    setSendingTestAlert(true);
    try {
      const headers = await getTenantDeviceHeaders(tenantId);
      if (!headers['x-device-token']) {
        throw new Error('Registe primeiro este dispositivo em Configurações para enviar alertas pela nuvem.');
      }
      const res = await fetch('/api/backups/email-alert', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', ...headers},
        body: JSON.stringify({
          tenantId,
          recipient: policy.notifyEmail.trim(),
          subject: `[MERCEARIA PRO POS · ${tenantId}] Teste de Alerta de Backup`,
          message: `Alerta de verificação da empresa ${settings.storeName} (${tenantId}). Backups locais e agenda activos.`,
        }),
      });
      const data = (await res.json()) as {alert?: {status: string; errorMessage?: string}; error?: string};
      if (!res.ok) {
        throw new Error(data.error || 'Falha ao enviar alerta.');
      }
      if (data.alert?.status === 'ENVIADO_SMTP') {
        showToast('Email de teste enviado via SMTP.', 'success');
      } else if (data.alert?.status === 'SMTP_NAO_CONFIGURADO') {
        showToast('SMTP não configurado no servidor. Configure SMTP_HOST, SMTP_USER e SMTP_PASS.', 'info');
      } else {
        showToast(data.alert?.errorMessage || 'Falha ao enviar email SMTP.', 'error');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao enviar teste.', 'error');
    } finally {
      setSendingTestAlert(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Important Device Loss Warning */}
      <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 flex items-start gap-3">
        <AlertTriangle className="h-5 w-5 text-amber-700 shrink-0 mt-0.5" />
        <div className="text-xs text-amber-950 space-y-1 leading-relaxed">
          <p className="font-bold text-sm">
            Segurança e Recuperação de Dados ({settings.storeName} · {tenantId})
          </p>
          <p>
            Backups automáticos locais correm de forma incremental ({policy?.incrementalMinutes || 5} em {policy?.incrementalMinutes || 5} minutos), diariamente às {policy?.dailyTime || '21:00'}, semanalmente e em cada fecho de caixa.
            <strong> Exporte periodicamente em ZIP ou JSON para outro dispositivo ou pen USB</strong> para protecção contra roubo ou avaria física.
          </p>
        </div>
      </div>

      {/* Actions Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
          <div className="flex items-center gap-2.5">
            <DatabaseBackup className="h-5 w-5 text-emerald-700" />
            <h2 className="text-base font-semibold text-slate-900">
              Exportação (ZIP / JSON) e Snapshot
            </h2>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Exporte todas as vendas, produtos, stock, fiado, fornecedores, caixa e identidade visual em pacote ZIP (com manifesto e checksum SHA-256) ou ficheiro JSON.
          </p>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Palavra-passe de encriptação AES-256 (opcional — recomendado para partilha)
            </label>
            <div className="relative">
              <Lock className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="password"
                value={exportPassword}
                onChange={(e) => setExportPassword(e.target.value)}
                placeholder="Deixe vazio para exportar sem palavra-passe"
                className="w-full min-h-[42px] pl-9 pr-3 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={handleExportZip}
              className="min-h-[44px] px-4 rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800 flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              <Archive className="h-4 w-4" />
              <span>Exportar ZIP Completo</span>
            </button>
            <button
              type="button"
              onClick={handleExportJson}
              className="min-h-[44px] px-4 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-800 hover:bg-slate-50 flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              <Download className="h-4 w-4" />
              <span>Exportar JSON</span>
            </button>
            <button
              type="button"
              onClick={handleManualSnapshot}
              className="min-h-[44px] px-4 rounded-xl border border-slate-300 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              Snapshot Agora
            </button>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
          <div className="flex items-center gap-2.5">
            <Upload className="h-5 w-5 text-slate-700" />
            <h2 className="text-base font-semibold text-slate-900">
              Restaurar Cópia de Segurança (.ZIP ou .JSON)
            </h2>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Suporta pacotes ZIP e ficheiros JSON (simples ou encriptados). Antes de restaurar, o sistema verifica a integridade SHA-256 e cria um snapshot de segurança pré-restauro.
          </p>

          <label className="inline-flex min-h-[44px] px-4 rounded-xl border border-slate-300 bg-slate-50 text-sm font-semibold text-slate-800 hover:bg-slate-100 items-center gap-2 cursor-pointer">
            <Upload className="h-4 w-4" />
            <span>Seleccionar Ficheiro (.zip ou .json)</span>
            <input
              type="file"
              accept=".json,.zip,application/json,application/zip"
              onChange={handleSelectBackupFile}
              className="sr-only"
            />
          </label>

          {pendingRestore && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 space-y-3 text-xs">
              <div className="space-y-0.5">
                <p className="font-semibold text-emerald-950">
                  Ficheiro válido — Resumo para restauro
                </p>
                <p className="text-emerald-800">
                  Esquema v{pendingRestore.preview.schemaVersion}
                  {pendingRestore.preview.tenantId
                    ? ` · Empresa: ${pendingRestore.preview.tenantName || pendingRestore.preview.tenantId} (${pendingRestore.preview.tenantId})`
                    : ''}
                  {pendingRestore.preview.encrypted ? ' · Desencriptado' : ''}
                  {pendingRestore.preview.checksumVerified ? ' · Integridade verificada' : ''}
                </p>
              </div>
              <ul className="grid grid-cols-2 gap-1.5 text-emerald-900 tabular-nums">
                <li>Data: {formatDateTimeMZ(pendingRestore.preview.exportedAt)}</li>
                <li>Utilizadores: {pendingRestore.preview.counts.users}</li>
                <li>Produtos: {pendingRestore.preview.counts.products}</li>
                <li>Vendas: {pendingRestore.preview.counts.sales}</li>
                <li>Clientes: {pendingRestore.preview.counts.customers}</li>
                <li>Compras: {pendingRestore.preview.counts.purchases}</li>
              </ul>

              {isCrossTenantBackup && (
                <div className="rounded-xl border border-red-300 bg-red-50 p-3 space-y-2.5 text-red-900">
                  <p className="font-semibold">
                    Atenção: este backup pertence à empresa{' '}
                    {pendingRestore.preview.tenantName || pendingRestore.envelope.tenantId} (
                    {pendingRestore.envelope.tenantId}), diferente da empresa activa ({tenantId}).
                  </p>
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={crossTenantConfirmed}
                      onChange={(e) => setCrossTenantConfirmed(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-red-700"
                    />
                    <span>
                      Confirmo que desejo substituir os dados da empresa activa ({tenantId}) por este backup externo.
                    </span>
                  </label>
                  <div>
                    <label className="block text-[11px] font-medium text-red-900 mb-1">
                      PIN da Proprietária actual ({tenantId}) para autorizar:
                    </label>
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={8}
                      value={crossTenantPin}
                      onChange={(e) => setCrossTenantPin(e.target.value.replace(/\D/g, ''))}
                      placeholder="••••"
                      className="w-full min-h-[38px] px-3 rounded-lg border border-red-300 bg-white text-sm font-mono-num"
                    />
                  </div>
                </div>
              )}

              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleOpenRestoreConfirm}
                  className="min-h-[40px] px-4 rounded-xl bg-emerald-700 text-white font-semibold hover:bg-emerald-800 whitespace-nowrap shrink-0"
                >
                  Confirmar Restauro
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPendingRestore(null);
                    setCrossTenantConfirmed(false);
                    setCrossTenantPin('');
                  }}
                  className="min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white text-slate-700 whitespace-nowrap shrink-0"
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Scheduled Policy & Email Alerts */}
      {policy && (
        <form
          onSubmit={handleSavePolicy}
          className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4"
        >
          <div className="flex items-center gap-2.5">
            <BellRing className="h-5 w-5 text-emerald-700" />
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Agenda Automática (5m / Diário / Semanal) & Alertas por Email
              </h3>
              <p className="text-xs text-slate-500">
                Configuração de cópias incrementais, fecho diário e notificações de segurança.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Incremental (minutos)
              </label>
              <input
                type="number"
                min={1}
                max={60}
                value={policy.incrementalMinutes}
                onChange={(e) =>
                  setPolicy({
                    ...policy,
                    incrementalMinutes: Math.max(1, Number(e.target.value) || 5),
                  })
                }
                className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm font-mono-num"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Backup Diário (Hora)
              </label>
              <input
                type="time"
                value={policy.dailyTime}
                onChange={(e) => setPolicy({...policy, dailyTime: e.target.value})}
                className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Consolidado Semanal
              </label>
              <select
                value={policy.weeklyDay}
                onChange={(e) =>
                  setPolicy({...policy, weeklyDay: Number(e.target.value)})
                }
                className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
              >
                <option value={0}>Domingo</option>
                <option value={6}>Sábado</option>
                <option value={1}>Segunda-feira</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Email para Alertas
              </label>
              <input
                type="email"
                value={policy.notifyEmail}
                onChange={(e) => setPolicy({...policy, notifyEmail: e.target.value})}
                placeholder="proprietaria@loja.co.mz"
                className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 text-sm"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={policy.alertOnFailure}
                onChange={(e) =>
                  setPolicy({...policy, alertOnFailure: e.target.checked})
                }
                className="h-4 w-4 accent-emerald-700"
              />
              <span>Enviar alerta por email se algum backup automático falhar</span>
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleTestEmailAlert}
                disabled={sendingTestAlert}
                className="min-h-[40px] px-3.5 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                {sendingTestAlert ? 'A enviar...' : 'Testar Email de Alerta'}
              </button>
              <button
                type="submit"
                disabled={savingPolicy}
                className="min-h-[40px] px-4 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800"
              >
                {savingPolicy ? 'A guardar...' : 'Guardar Agenda'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Cloud Backups Summary (when synced) */}
      {cloudBackups.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center gap-2">
            <Cloud className="h-4 w-4 text-emerald-700" />
            <h3 className="text-sm font-semibold text-slate-900">
              Cópias Guardadas na Nuvem ({cloudBackups.length})
            </h3>
          </div>
          <div className="divide-y divide-slate-100 text-xs">
            {cloudBackups.slice(0, 8).map((cb) => (
              <div key={cb.id} className="px-5 py-2.5 flex items-center justify-between gap-3">
                <div>
                  <span className="font-semibold text-slate-800">{cb.type}</span>
                  <span className="text-slate-500"> · {cb.summary}</span>
                </div>
                <span className="text-slate-500 tabular-nums">
                  {formatDateTimeMZ(cb.createdAt)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Snapshot History */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
          <History className="h-4 w-4 text-slate-500" />
          <h3 className="text-sm font-semibold text-slate-900">
            Histórico de Cópias Locais ({backups?.length || 0})
          </h3>
        </div>
        {!backups || backups.length === 0 ? (
          <p className="p-6 text-xs text-slate-500 text-center">
            Ainda não foram criados snapshots locais.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-3 px-4 font-semibold">Data / Hora</th>
                  <th className="py-3 px-4 font-semibold">Tipo</th>
                  <th className="py-3 px-4 font-semibold">Resumo</th>
                  <th className="py-3 px-4 font-semibold text-right">Tamanho</th>
                  <th className="py-3 px-4 font-semibold">Estado</th>
                  <th className="py-3 px-4 font-semibold text-right">Descarregar</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {backups.map((b) => (
                  <tr key={b.id}>
                    <td className="py-2.5 px-4 tabular-nums">
                      {formatDateTimeMZ(b.createdAt)}
                    </td>
                    <td className="py-2.5 px-4 font-medium">
                      {BACKUP_TYPE_LABELS[b.type] || b.type}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">{b.summary}</td>
                    <td className="py-2.5 px-4 text-right font-mono-num">
                      {(b.sizeBytes / 1024).toFixed(1)} KB
                    </td>
                    <td className="py-2.5 px-4 text-emerald-700 font-semibold">
                      {b.status}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => downloadBackupRecord(b)}
                        className="text-emerald-700 font-semibold hover:underline"
                      >
                        JSON
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Password prompt for encrypted backup */}
      <Modal
        open={Boolean(pendingEncryptedRaw)}
        onClose={() => {
          setPendingEncryptedRaw(null);
          setDecryptPassword('');
        }}
        title="Backup Protegido"
        subtitle="Introduza a palavra-passe usada ao exportar este ficheiro"
        size="sm"
      >
        <form onSubmit={handleDecryptSubmit} className="space-y-4">
          <input
            type="password"
            value={decryptPassword}
            onChange={(e) => setDecryptPassword(e.target.value)}
            placeholder="Palavra-passe do backup"
            className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 text-sm"
            autoFocus
            required
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setPendingEncryptedRaw(null);
                setDecryptPassword('');
              }}
              className="min-h-[42px] px-4 rounded-xl border border-slate-300 text-sm font-medium text-slate-700"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={decrypting}
              className="min-h-[42px] px-4 rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800 disabled:opacity-60"
            >
              {decrypting ? 'A desencriptar...' : 'Desencriptar'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={handleConfirmRestore}
        loading={restoring}
        title="Confirmar Restauro da Base de Dados"
        description="Esta acção substituirá os dados actuais pelos dados do ficheiro seleccionado. Será criado automaticamente um backup de segurança antes de prosseguir."
        confirmLabel="Restaurar Agora"
        danger
      />
    </div>
  );
}
