import React from 'react';
import {createRoot} from 'react-dom/client';
import {BankReconciliationView} from '../src/components/banking/BankReconciliationView';
import { MAKD_CREDIT_COMPANY_ID } from '../src/domain/makdCreditCompany';
import {Store} from './StoreStub';
function Fixture(){
 const [data,setData]=React.useState<any>(null);
 const forceSync=async()=>setData(await (await fetch('/fixture/state')).json());
 React.useEffect(()=>{localStorage.setItem('nexoss_active_company_id',MAKD_CREDIT_COMPANY_ID);void forceSync();},[]);
 if(!data)return null;
 return <Store.Provider value={{...data,activeCompanyId:MAKD_CREDIT_COMPANY_ID,forceSync,exchangeRate:900, accounts:[],expenses:[],
   addBankMovement:()=>{throw Error('Unexpected new bank movement')},updateBankMovement:()=>{throw Error('Unexpected generic bank update')},
   reconcileCasheaPayment:()=>{throw Error('Unexpected full settlement')},importBankMovements:()=>{throw Error('Unexpected import')}}}>
    <BankReconciliationView quotaPilot canLinkQuota/>
 </Store.Provider>
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
