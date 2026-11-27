import React, {useMemo, useState} from 'react';
import {useLiveQuery} from 'dexie-react-hooks';
import {Search} from 'lucide-react';
import {db} from '../../database/db';
import {useActiveTenantId} from '../../hooks/useTenant';
import {formatDateTimeMZ} from '../../utils/dates';
import {belongsToTenant} from '../../utils/tenantScope';

export function AuditLogsPage() {
  const tenantId = useActiveTenantId();
  const logs = useLiveQuery(
    async () => {
      const all = await db.auditLogs.orderBy('createdAt').reverse().toArray();
      return all.filter((l) => belongsToTenant(l, tenantId)).slice(0, 300);
    },
    [tenantId]
  );
  const [search, setSearch] = useState('');

  const filtered = useMemo(() => {
    if (!logs) return [];
    const term = search.trim().toLowerCase();
    if (!term) return logs;
    return logs.filter(
      (l) =>
        l.userName.toLowerCase().includes(term) ||
        l.action.toLowerCase().includes(term) ||
        l.description.toLowerCase().includes(term)
    );
  }, [logs, search]);

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Registo de Auditoria e Segurança
          </h2>
          <p className="text-xs text-slate-500">
            Histórico imutável das operações comerciais e eventos de segurança
          </p>
        </div>
        <div className="relative w-full sm:w-72">
          <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filtrar auditoria..."
            className="w-full min-h-[42px] pl-10 pr-3 rounded-xl border border-slate-300 text-sm"
          />
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            Sem registos encontrados.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-3 px-4 font-semibold">Data / Hora</th>
                  <th className="py-3 px-4 font-semibold">Utilizador</th>
                  <th className="py-3 px-4 font-semibold">Acção</th>
                  <th className="py-3 px-4 font-semibold">Entidade</th>
                  <th className="py-3 px-4 font-semibold">Descrição</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 tabular-nums text-slate-600 whitespace-nowrap">
                      {formatDateTimeMZ(log.createdAt)}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-slate-900 whitespace-nowrap">
                      {log.userName}
                    </td>
                    <td className="py-2.5 px-4 font-mono-num text-emerald-800 font-semibold whitespace-nowrap">
                      {log.action}
                    </td>
                    <td className="py-2.5 px-4 text-slate-500 whitespace-nowrap">
                      {log.entity}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700">{log.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
