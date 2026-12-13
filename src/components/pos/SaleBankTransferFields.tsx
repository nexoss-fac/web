import React from 'react';
import type { TransferDetails } from '../../domain/saleBankTransfer';

export function SaleBankTransferFields({ value, onChange, banks }: {
  value: TransferDetails;
  onChange: (next: TransferDetails) => void;
  banks: string[];
}) {
  const list = React.useId();
  const cls = 'mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs';
  return <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3">
    <div className="grid gap-2 sm:grid-cols-[5rem_1fr_1fr]">
      <label className="text-xs font-bold">Moneda <select value={value.currency} className={cls}
        onChange={e => onChange({ ...value, currency: e.target.value === 'USD' ? 'USD' : 'Bs' })}><option>Bs</option><option>USD</option></select></label>
      <label className="text-xs font-bold">Banco receptor <input value={value.bank} className={cls} list={list} maxLength={100}
        placeholder="Nombre del banco" onChange={e => onChange({ ...value, bank: e.target.value })} /></label>
      <label className="text-xs font-bold">Referencia <input value={value.reference} className={cls} maxLength={80}
        placeholder="Número de operación" onChange={e => onChange({ ...value, reference: e.target.value })} /></label>
      <datalist id={list}>{banks.map(bank => <option key={bank} value={bank} />)}</datalist>
    </div>
    <p className="mt-2 text-xs text-slate-600">Verifica que el pago llegó antes de facturar. Registrar el pago no concilia el extracto ni genera otro movimiento bancario.</p>
  </div>;
}
