import {readReceiptLocally} from './readVatReceipt.ts';
import {parsePaymentReceiptDraft} from './paymentReceiptDraft.ts';

export function readPaymentReceipt(file:File) {
  return readReceiptLocally(file,parsePaymentReceiptDraft,result=>result.kind==='retention'||result.kind==='notCompleted'||
    (Boolean(result.draft.day)&&Boolean(result.draft.amountBs)&&Boolean(result.draft.reference)));
}
