import React, { useEffect, useId, useRef, useState } from 'react';
import { orderCustomerLookupKey, type OrderCustomerDetails, type OrderCustomerSuggestion } from '../../domain/orderCustomerDraft';

type Field = 'name' | 'document';
type Props = {
  companyId: string; name: string; document: string; selectedId: string;
  disabled?: boolean; onEdit: (field: Field, value: string) => void;
  onSelect: (details: OrderCustomerDetails) => void;
  onSelectionPending: (pending:boolean) => void;
};
type SearchState = { key: string; results: OrderCustomerSuggestion[]; status: 'loading' | 'error' | 'ready' };

const endpoint = '/api/customer-orders/customer-suggestions';

export function OrderCustomerPicker({ companyId, name, document, selectedId, disabled, onEdit, onSelect, onSelectionPending }: Props) {
  const id = useId();
  const [focused, setFocused] = useState<Field | null>(null);
  const [search, setSearch] = useState<SearchState | null>(null);
  const [active, setActive] = useState(-1);
  const [selecting, setSelecting] = useState(false);
  const [selectError, setSelectError] = useState(false);
  const selectingRequest = useRef<AbortController | null>(null);
  const key = !disabled && !selectedId && focused ? orderCustomerLookupKey(focused === 'name' ? name : document) : null;
  const response = key && search?.key === key ? search : null;
  const suggestions = response?.results ?? [];
  useEffect(() => () => selectingRequest.current?.abort(), []);

  useEffect(() => {
    if (!key || !companyId) return;
    const abort = new AbortController();
    setSearch({ key, results: [], status: 'loading' });
    setActive(-1);
    const timer = setTimeout(async () => {
      try {
        const r = await fetch(`${endpoint}?q=${encodeURIComponent(key)}`, {
          headers: { 'X-Company-Id': companyId }, cache: 'no-store', signal: abort.signal,
        });
        if (!r.ok) throw new Error('Búsqueda no disponible');
        const data = await r.json();
        if (!Array.isArray(data?.customers)) throw new Error('Respuesta inválida');
        if (!abort.signal.aborted) setSearch({ key, results: data.customers, status: 'ready' });
      } catch {
        if (!abort.signal.aborted) setSearch({ key, results: [], status: 'error' });
      }
    }, 250);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [key, companyId]);

  const choose = async (suggestion: OrderCustomerSuggestion) => {
    selectingRequest.current?.abort();
    const abort = new AbortController();
    selectingRequest.current = abort;
    setFocused(null); setSelectError(false); setSelecting(true); onSelectionPending(true);
    try {
      const r = await fetch(`${endpoint}/${encodeURIComponent(suggestion.id)}`, {
        headers: { 'X-Company-Id': companyId }, cache: 'no-store', signal: abort.signal,
      });
      if (!r.ok) throw new Error('Cliente no disponible');
      const data = await r.json();
      if (data?.customer?.id !== suggestion.id || typeof data.customer.name !== 'string' ||
          typeof data.customer.document !== 'string' || typeof data.customer.phone !== 'string' ||
          typeof data.customer.address !== 'string') throw new Error('Respuesta inválida');
      if (!abort.signal.aborted) onSelect({
        ...data.customer,
        branches: Array.isArray(data.customer.branches) ? data.customer.branches.filter((x: any)=>x && typeof x.id==='string' && typeof x.name==='string' && typeof x.address==='string') : undefined,
      });
    } catch {
      if (!abort.signal.aborted) setSelectError(true);
    } finally {
      if (!abort.signal.aborted) {setSelecting(false); onSelectionPending(false);}
    }
  };

  function field(kind: Field, value: string, placeholder: string) {
    const open = focused === kind && Boolean(key) && !selecting;
    const listId = `${id}-${kind}-list`;
    return <div className="relative min-w-0" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setFocused(old => old === kind ? null : old);
    }}>
      <input
        value={value} placeholder={placeholder} aria-label={kind === 'name' ? 'Supermercado o nombre del cliente' : 'RIF o documento del cliente'}
        role="combobox" aria-autocomplete="list" aria-expanded={open && suggestions.length > 0}
        aria-controls={open && suggestions.length ? listId : undefined}
        aria-activedescendant={open && suggestions[active] ? `${listId}-${active}` : undefined}
        autoComplete="off" disabled={disabled}
        className="w-full rounded-lg border p-3 text-sm"
        onFocus={() => setFocused(kind)}
        onChange={event => {
          selectingRequest.current?.abort();
          setSelecting(false); onSelectionPending(false); setSelectError(false); setFocused(kind);
          onEdit(kind, event.target.value);
        }}
        onKeyDown={event => {
          if (event.key === 'Escape' && open) { setFocused(null); return; }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            if (!suggestions.length) { setFocused(kind); return; }
            event.preventDefault();
            setActive(old => event.key === 'ArrowDown' ? (old + 1) % suggestions.length : old <= 0 ? suggestions.length - 1 : old - 1);
          }
          if (event.key === 'Enter' && open && suggestions[active]) {
            event.preventDefault(); void choose(suggestions[active]);
          }
        }}
      />
      {open && <div className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg">
        {!response || response.status === 'loading'
          ? <p role="status" className="px-3 py-2 text-sm text-slate-600">Buscando clientes guardados…</p>
          : response.status === 'error'
            ? <p role="status" className="px-3 py-2 text-sm text-slate-600">No se pudo buscar. Puedes continuar a mano.</p>
            : !suggestions.length
              ? <p role="status" className="px-3 py-2 text-sm text-slate-600">No hay coincidencias en esta empresa. Puedes continuar a mano.</p>
              : <ul id={listId} role="listbox" aria-label="Clientes guardados de esta empresa">
                {suggestions.map((suggestion, index) => <li
                  id={`${listId}-${index}`} key={suggestion.id} role="option" aria-selected={index === active}
                  className={index === active ? 'bg-indigo-50' : ''}
                ><button type="button" tabIndex={-1} className="w-full px-3 py-2 text-left text-sm hover:bg-indigo-50"
                  onMouseDown={event => event.preventDefault()} onClick={() => void choose(suggestion)}>
                  <span className="block break-words font-semibold text-slate-900">{suggestion.name}</span>
                  <span className="block text-xs text-slate-600">{suggestion.document || 'Sin documento'}</span>
                </button></li>)}
              </ul>}
      </div>}
    </div>;
  }

  return <>
    {field('name', name, 'Busca supermercado o cliente… *')}
    {field('document', document, 'Busca RIF o documento…')}
    {selecting
      ? <p role="status" className="sm:col-span-2 text-xs text-slate-600">Cargando los datos del cliente…</p>
      : selectError
        ? <p role="status" className="sm:col-span-2 text-xs text-rose-700">No se pudo completar el cliente; intenta de nuevo o continúa a mano.</p>
        : selectedId
          ? <p role="status" className="sm:col-span-2 text-xs text-slate-600">Cliente guardado seleccionado. Confirma la dirección principal y elige la sucursal si la entrega es en otra sede.</p>
          : null}
  </>;
}
