import { useEffect, useState } from 'react';
import { parseCompanyPaymentProcesses, type CompanyPaymentProcesses } from '../domain/companyPaymentProcesses';

export type CompanyPaymentProcessView = {
  companyId: string;
  processes: CompanyPaymentProcesses;
  canEdit: boolean;
  binancePayAvailable: false;
  bdvVerificationAvailable: boolean;
};
export const PAYMENT_PROCESSES_UPDATED = 'nexoss:payment-processes-updated';

export function useCompanyPaymentProcesses(companyId: string) {
  const [view, setView] = useState<CompanyPaymentProcessView | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const changed = (event: Event) => {
      if ((event as CustomEvent<string>).detail === companyId) setReload(value => value + 1);
    };
    window.addEventListener(PAYMENT_PROCESSES_UPDATED, changed);
    return () => window.removeEventListener(PAYMENT_PROCESSES_UPDATED, changed);
  }, [companyId]);
  useEffect(() => {
    const controller = new AbortController();
    setView(null); setError('');
    if (!companyId) return () => controller.abort();
    void (async () => {
      try {
        const response = await fetch('/api/company/payment-processes', {
          headers: { 'x-company-id': companyId }, cache: 'no-store', signal: controller.signal,
        });
        const value = await response.json();
        const processes = parseCompanyPaymentProcesses(value?.processes);
        if (!response.ok || value?.companyId !== companyId || !processes || value.binancePayAvailable !== false || typeof value.bdvVerificationAvailable !== 'boolean') {
          throw new Error('No se pudieron validar los procesos de cobro de esta empresa.');
        }
        if (!controller.signal.aborted) setView({ companyId, processes, canEdit: value.canEdit === true, binancePayAvailable: false, bdvVerificationAvailable: value.bdvVerificationAvailable });
      } catch {
        if (!controller.signal.aborted) setError('No se pudo consultar la configuración de cobros.');
      }
    })();
    return () => controller.abort();
  }, [companyId, reload]);
  return { view: view?.companyId === companyId ? view : null, error, retry: () => setReload(n => n + 1) };
}
