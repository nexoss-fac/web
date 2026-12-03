import type {Express,Request,Response} from 'express';
import type {getNeonSql} from '../db.ts';
import {actaCode,actaHash,actaToken,codeHash,companySigningKey,completeActa,signingCompanyIds,signingKey,unlockActa,validateTrace} from './dentalActaSigningStore.ts';
import {actaPublicCsp,actaPublicPage} from './dentalActaPublicPage.ts';
type Sql=NonNullable<ReturnType<typeof getNeonSql>>;
export const actaCompany=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const unavailable='El enlace o código no está disponible. Si venció, pide otro a la clínica.';
export function privateActaHeaders(res:Response){
 res.set({'Cache-Control':'private, no-store, max-age=0','X-Robots-Tag':'noindex, nofollow, noarchive','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});
}
type Access=<T>(companyId:string,work:(sql:Sql)=>Promise<T>)=>Promise<T|null>;
export function registerDentalActaPublic(app:Express,access:Access){
 app.get('/firmar-acta',(_req,res)=>{
  privateActaHeaders(res);res.set('Content-Security-Policy',actaPublicCsp);
  if(!signingKey()||!signingCompanyIds().length)return res.status(404).type('text').send(unavailable);
  return res.type('html').send(actaPublicPage);
 });
 const windows=new Map<string,{end:number;count:number}>();
 function rate(req:Request,res:Response,next:()=>void){
   privateActaHeaders(res);
   const now=Date.now(), ip=req.ip||req.socket.remoteAddress||'unknown';
   let slot=windows.get(ip);
   if(!slot||slot.end<now){
    if(windows.size>=1000)for(const [k,v] of windows)if(v.end<now)windows.delete(k);
    if(windows.size>=1000&&!windows.has(ip))return res.status(429).json({error:'Demasiados intentos. Espera un momento.'});
    slot={end:now+60_000,count:0};windows.set(ip,slot);
   }
   if(++slot.count>100)return res.status(429).json({error:'Demasiados intentos. Espera un momento.'});
   next();
 }
 function operation(mode:'review'|'sign'){
  return async(req:Request,res:Response)=>{
   privateActaHeaders(res);
   const {company,token,code,session,reviewDigest,trace,accepted}=req.body??{};
   const bad=()=>res.status(404).json({error:unavailable});
   if(!req.is('application/json')||!actaCompany(company)||!actaToken(token)||Number(req.get('content-length')??0)>45000)return bad();
   const key=companySigningKey(company);if(!key)return bad();
   if(req.get('Sec-Fetch-Site')&&req.get('Sec-Fetch-Site')!=='same-origin')return bad();
   if(mode==='review'){
    if(!actaCode(code))return bad();
    const data=await access(company,sql=>unlockActa(sql,company,actaHash(token),codeHash(key,token,code)));
    return data?res.json(data):bad();
   }
   const points=validateTrace(trace);
   if(!actaToken(session)||typeof reviewDigest!=='string'||!/^[0-9a-f]{64}$/.test(reviewDigest)||!points||accepted!==true)
    return res.status(422).json({error:'La firma no está completa. Vuelve a dibujarla o solicita ayuda a la clínica.'});
   const saved=await access(company,sql=>completeActa(sql,company,actaHash(token),session,reviewDigest,points));
   return saved?res.json({signed:true}):bad();
  };
 }
 app.post('/api/public/dental-acta/review',rate,operation('review'));
 app.post('/api/public/dental-acta/sign',rate,operation('sign'));
}
