export type OrderCustomerSuggestion = { id: string; name: string; document: string };
export type OrderCustomerBranch = { id: string; name: string; address: string };
export type OrderCustomerDetails = OrderCustomerSuggestion & { phone: string; address: string; branches?: OrderCustomerBranch[] };
export type OrderCustomerDraft = {
  selectedId: string; name: string; document: string; phone: string; address: string;
  branch: string; branchAddress: string; branches?: OrderCustomerBranch[];
};

export const emptyOrderCustomer: OrderCustomerDraft = {
  selectedId: '', name: '', document: '', phone: '', address: '', branch: '', branchAddress: '',
};

export function selectOrderCustomer(draft: OrderCustomerDraft, details: OrderCustomerDetails): OrderCustomerDraft {
  const sameCustomer = draft.selectedId === details.id;
  return {
    selectedId: details.id, name: details.name, document: details.document,
    phone: details.phone, address: details.address,
    ...(details.branches?.length ? { branches: details.branches } : {}),
    // A fiscal address is not a shipping destination; no branch is inferred.
    branch: sameCustomer ? draft.branch : '',
    branchAddress: sameCustomer ? draft.branchAddress : '',
  };
}

export function editOrderCustomerIdentity(draft: OrderCustomerDraft, field: 'name' | 'document', value: string): OrderCustomerDraft {
  if (draft[field] === value) return draft;
  if (!draft.selectedId) return { ...draft, [field]: value };
  return { ...emptyOrderCustomer, [field]: value };
}

export function orderCustomerLookupKey(value: string) {
  const query = value.trim().slice(0, 80);
  if (query.length < 2) return null;
  return query;
}
