import { useEffect, useRef, useState } from 'react';
import { parseCompanyDocumentIdentity, type CompanyDocumentIdentity } from '../domain/companyDocumentBrand';

function activeCompanyId(): string {
  return typeof window === 'undefined' ? '' : window.localStorage.getItem('nexoss_active_company_id') || '';
}

/** A logo always belongs to the authorized, current tenant. Never fall back to a cached logo. */
export function useCompanyDocumentIdentity(refreshKey?: string): CompanyDocumentIdentity & { loading: boolean } {
  const [identity, setIdentity] = useState<CompanyDocumentIdentity | null>(null);
  const [loadedKey, setLoadedKey] = useState('');
  const requestKey = activeCompanyId() + ':' + (refreshKey ?? '');
  useEffect(() => {
    let live = true;
    let controller: AbortController | undefined;
    const reload = () => {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      const expectedCompanyId = activeCompanyId();
      const key = expectedCompanyId + ':' + (refreshKey ?? '');
      setIdentity(null);
      setLoadedKey('');
      if (!expectedCompanyId) return;
      void (async () => {
        try {
          const response = await fetch('/api/company/identity', {
            headers: { 'X-Company-Id': expectedCompanyId }, cache: 'no-store', signal,
          });
          if (!response.ok) return;
          const parsed = parseCompanyDocumentIdentity(await response.json(), expectedCompanyId);
          if (live && !signal.aborted && activeCompanyId() === expectedCompanyId) setIdentity(parsed);
        } catch {
          // An unavailable logo never blocks document printing or falls back to a different tenant.
        } finally {
          if (live && !signal.aborted && activeCompanyId() === expectedCompanyId) setLoadedKey(key);
        }
      })();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === 'nexoss_active_company_id') reload();
    };
    reload();
    window.addEventListener('nexoss:company-selected', reload);
    window.addEventListener('nexoss:company-profile-updated', reload);
    window.addEventListener('storage', onStorage);
    return () => {
      live = false;
      controller?.abort();
      window.removeEventListener('nexoss:company-selected', reload);
      window.removeEventListener('nexoss:company-profile-updated', reload);
      window.removeEventListener('storage', onStorage);
    };
  }, [refreshKey]);

  const companyId = activeCompanyId();
  const verified = loadedKey === requestKey && identity?.companyId === companyId ? identity : null;
  return {
    companyId,
    companyName: verified?.companyName ?? '',
    logoUrl: verified?.logoUrl ?? '',
    printAddress: verified?.printAddress ?? '',
    loading: Boolean(companyId && loadedKey !== requestKey),
  };
}

/** A modal left open by a company switch must not rebrand the original record for the new company. */
export function useDocumentCompanyScope(documentId?: string): boolean {
  const currentCompanyId = activeCompanyId();
  const holder = useRef({ companyId: currentCompanyId, documentId });
  if (!documentId || holder.current.documentId !== documentId) {
    holder.current = { companyId: currentCompanyId, documentId };
  }
  return !documentId || holder.current.companyId === currentCompanyId;
}
