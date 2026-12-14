import {randomBytes,randomUUID} from 'node:crypto';
import type {Express,Request,Response} from 'express';
import {tenantStorageContext} from '../multiempresa/companyAccess.ts';
import {checkedProofBytes,exchangeGoogleCode,gmailPilotConfig,GMAIL_READ_SCOPE,GMAIL_RETURN_PATH,googleConsentUrl,googleMail,GoogleMailError,
  openGoogleSecret,receiptAttachments,RECEIPT_LABEL,refreshGoogleToken,revokeGoogleToken,safeReceiptSearch,sealGoogleSecret,
  sha256,tokenContext,validProviderId,type GmailPilotConfig,type GoogleMessage} from '../mail/lexxGmail.ts';

const ROOT='/api/lexx/gmail';
type Sql={(query:TemplateStringsArray,...values:unknown[]):Promise<any[]>;query(statement:string):Promise<unknown>};
type Tenant={companyId:string;uid:string;role:string};
type Connection={connection_id:string;mailbox:string;label_id:string;refresh_cipher:string;connected_at:string};
const createGrant=`CREATE TABLE IF NOT EXISTS nexoss_lexx_gmail_grants (
  company_id uuid PRIMARY KEY, connection_id uuid NOT NULL, mailbox text NOT NULL,
  label_id text NOT NULL, refresh_cipher text NOT NULL, connected_by text NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT now()
)`;
const createStates=`CREATE TABLE IF NOT EXISTS nexoss_lexx_gmail_states (
  company_id uuid NOT NULL, uid text NOT NULL, state_hash text NOT NULL,
  verifier_cipher text NOT NULL, expires_at timestamptz NOT NULL, exchanging boolean NOT NULL DEFAULT false,
  PRIMARY KEY(company_id,uid)
)`;

export function registerLexxGmailRoutes(app:Express,deps:{getNeonSql:()=>Sql|null;fetcher?:typeof fetch;env?:Record<string,string|undefined>}){
  app.get(GMAIL_RETURN_PATH,(_req,res,next)=>{
    res.set('Cache-Control','private, no-store');res.set('Referrer-Policy','no-referrer');next();
  });
  const network=deps.fetcher??fetch;
  const initialized=new WeakMap<Sql,Promise<void>>();
  const init=async(sql:Sql)=>{
    if(!initialized.has(sql))initialized.set(sql,(async()=>{await sql.query(createGrant);await sql.query(createStates);})()
      .catch(e=>{initialized.delete(sql);throw e;}));
    await initialized.get(sql);
  };
  type Handler=(req:Request,res:Response,t:Tenant,config:GmailPilotConfig,sql:Sql)=>Promise<unknown>;
  const scoped=(op:Handler,options:{owner?:boolean;status?:boolean}={})=>async(req:Request,res:Response)=>{
    res.set('Cache-Control','private, no-store');res.set('Referrer-Policy','no-referrer');
    const t=tenantStorageContext.getStore();
    if(!t?.uid||!t.connectionString||!['owner','admin'].includes(t.role)||(options.owner&&t.role!=='owner'))
      return res.status(403).json({error:'Tu rol no permite acceder al buzón de cobranza.'});
    const config=gmailPilotConfig(t.companyId,deps.env);
    if(!config)return options.status?res.json({available:false}):res.status(404).json({error:'El buzón no está habilitado para esta empresa.'});
    const sql=deps.getNeonSql();
    if(!sql)return res.status(503).json({error:'No se pudo acceder a la empresa activa.'});
    try{await init(sql);return await op(req,res,t,config,sql);}
    catch(e){
      if(e instanceof GoogleMailError&&[400,401,403].includes(e.status))
        return res.status(409).json({error:'Google no autorizó el acceso solicitado. Revisa el permiso del buzón.'});
      return res.status(503).json({error:'No se pudo completar la consulta del buzón.'});
    }
  };
  const lookup=async(sql:Sql,t:Tenant,config:GmailPilotConfig):Promise<Connection|undefined>=>{
    const [row]=await sql`SELECT connection_id,mailbox,label_id,refresh_cipher,connected_at FROM nexoss_lexx_gmail_grants
      WHERE company_id=${t.companyId}::uuid AND mailbox=${config.mailbox}`;
    return row;
  };
  const stillConnected=async(sql:Sql,t:Tenant,config:GmailPilotConfig,c:Connection)=>(await lookup(sql,t,config))?.connection_id===c.connection_id;
  const access=async(sql:Sql,t:Tenant,config:GmailPilotConfig)=>{
    const grant=await lookup(sql,t,config);
    if(!grant)return null;
    const refresh=openGoogleSecret(grant.refresh_cipher,config.key,tokenContext(t.companyId,grant.mailbox));
    const tokens=await refreshGoogleToken(network,config,refresh);
    if(!tokens.access_token||tokens.token_type?.toLowerCase()!=='bearer'||
      (tokens.scope&&tokens.scope.trim()!==GMAIL_READ_SCOPE))return null;
    return {grant,token:tokens.access_token};
  };
  const getMessage=(token:string,id:string)=>googleMail<GoogleMessage>(network,token,'messages/'+encodeURIComponent(id),
    new URLSearchParams({format:'full',fields:'id,labelIds,internalDate,payload(headers,parts,filename,mimeType,body(attachmentId,size),partId)'}));
  const checkLabel=(msg:GoogleMessage,c:Connection)=>Array.isArray(msg.labelIds)&&msg.labelIds.includes(c.label_id);
  const safeHeader=(msg:GoogleMessage,name:string)=>(msg.payload?.headers?.find(h=>h.name.toLowerCase()===name)?.value||'')
    .replace(/[\p{Cc}\p{Cf}]/gu,' ').slice(0,160);

  app.get(ROOT+'/status',scoped(async(_req,res,t,config,sql)=>{
    const grant=await lookup(sql,t,config);
    return res.json({available:true,connected:Boolean(grant),mayManage:t.role==='owner',mailbox:config.mailbox,label:RECEIPT_LABEL});
  },{status:true}));

  app.post(ROOT+'/authorize',scoped(async(req,res,t,config,sql)=>{
    if(req.body?.reviewed!==true)return res.status(400).json({error:'Confirma que es el buzón exclusivo de cobranza.'});
    if(await lookup(sql,t,config))return res.status(409).json({error:'El buzón ya está conectado.'});
    const state=randomBytes(32).toString('base64url'),verifier=randomBytes(48).toString('base64url');
    const cipher=sealGoogleSecret(verifier,config.key,tokenContext(t.companyId,config.mailbox)+':state:'+t.uid);
    await sql`INSERT INTO nexoss_lexx_gmail_states(company_id,uid,state_hash,verifier_cipher,expires_at)
      VALUES(${t.companyId}::uuid,${t.uid},${sha256(state)},${cipher},now()+interval '10 minutes')
      ON CONFLICT (company_id,uid) DO UPDATE SET state_hash=excluded.state_hash,verifier_cipher=excluded.verifier_cipher,expires_at=excluded.expires_at,exchanging=false`;
    return res.json({url:googleConsentUrl(config,state,verifier),state});
  },{owner:true}));

  app.post(ROOT+'/complete',scoped(async(req,res,t,config,sql)=>{
    const {state,code}=req.body||{};
    if(typeof state!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(state)||typeof code!=='string'||code.length<8||
        code.length>4096||/[\s\p{Cc}]/u.test(code))return res.status(400).json({error:'La autorización no es válida.'});
    const [row]=await sql`UPDATE nexoss_lexx_gmail_states SET exchanging=true WHERE company_id=${t.companyId}::uuid AND uid=${t.uid}
      AND state_hash=${sha256(state)} AND expires_at>now() AND exchanging=false RETURNING verifier_cipher`;
    if(!row)return res.status(409).json({error:'La autorización venció o pertenece a otra sesión. Vuelve a conectar el buzón.'});
    const verifier=openGoogleSecret(row.verifier_cipher,config.key,tokenContext(t.companyId,config.mailbox)+':state:'+t.uid);
    const tokens=await exchangeGoogleCode(network,config,code,verifier);
    if(!tokens.access_token||!tokens.refresh_token||tokens.token_type?.toLowerCase()!=='bearer'||tokens.scope?.trim()!==GMAIL_READ_SCOPE)
      return res.status(409).json({error:'Google no concedió únicamente el permiso de lectura solicitado.'});
    const profile=await googleMail<{emailAddress?:string}>(network,tokens.access_token,'profile');
    if(profile.emailAddress?.trim().toLowerCase()!==config.mailbox)
      return res.status(409).json({error:'La cuenta autorizada no es el buzón de cobranza configurado para esta empresa.'});
    const labelData=await googleMail<{labels?:{id:string;name:string;type?:string}[]}>(network,tokens.access_token,'labels',
      new URLSearchParams({fields:'labels(id,name,type)'}));
    const labels=(labelData.labels||[]).filter(l=>l.name===RECEIPT_LABEL&&l.type==='user'&&validProviderId(l.id));
    if(labels.length!==1)return res.status(409).json({error:'Crea en ese Gmail la etiqueta «Cobranza Lexx» y vuelve a autorizar.'});
    const refresh=sealGoogleSecret(tokens.refresh_token,config.key,tokenContext(t.companyId,config.mailbox));
    const [saved]=await sql`WITH confirmed AS (
      DELETE FROM nexoss_lexx_gmail_states WHERE company_id=${t.companyId}::uuid AND uid=${t.uid}
        AND state_hash=${sha256(state)} AND exchanging AND expires_at>now() RETURNING company_id
      )
      INSERT INTO nexoss_lexx_gmail_grants(company_id,connection_id,mailbox,label_id,refresh_cipher,connected_by)
      SELECT company_id,${randomUUID()}::uuid,${config.mailbox},${labels[0].id},${refresh},${t.uid} FROM confirmed
      ON CONFLICT(company_id) DO NOTHING RETURNING connection_id`;
    if(!saved)return res.status(409).json({error:'Ya existe una conexión. Desconéctala antes de reemplazarla.'});
    return res.json({connected:true,mailbox:config.mailbox});
  },{owner:true}));

  app.delete(ROOT+'/connection',scoped(async(_req,res,t,config,sql)=>{
    // Invalidate pending authorizations too. Never depend on Google for local revocation.
    await sql`DELETE FROM nexoss_lexx_gmail_states WHERE company_id=${t.companyId}::uuid`;
    const [row]=await sql`DELETE FROM nexoss_lexx_gmail_grants WHERE company_id=${t.companyId}::uuid RETURNING mailbox,refresh_cipher`;
    let providerRevoked=!row;
    if(row)try{
      providerRevoked=await revokeGoogleToken(network,openGoogleSecret(row.refresh_cipher,config.key,tokenContext(t.companyId,row.mailbox)));
    }catch{/* Access was removed locally. */ }
    return res.json({connected:false,providerRevoked});
  },{owner:true}));

  app.post(ROOT+'/search',scoped(async(req,res,t,config,sql)=>{
    const q=safeReceiptSearch(req.body?.query);
    if(!q)return res.status(400).json({error:'Escribe un número, referencia o nombre de cliente, sin filtros especiales.'});
    const valid=await access(sql,t,config);
    if(!valid)return res.status(409).json({error:'El buzón de cobranza no está conectado.'});
    const listed=await googleMail<{messages?:{id:string}[]}>(network,valid.token,'messages',
      new URLSearchParams({q,labelIds:valid.grant.label_id,maxResults:'8',includeSpamTrash:'false',fields:'messages(id)'}));
    const ids=(listed.messages||[]).slice(0,8).map(x=>x.id).filter(validProviderId);
    const messages=await Promise.all(ids.map(async id=>{
      try{
        const msg=await getMessage(valid.token,id);
        if(msg.id!==id||!checkLabel(msg,valid.grant))return null;
        const files=receiptAttachments(msg.payload);
        if(!files.length)return null;
        const when=Number(msg.internalDate);
        const date=Number.isFinite(when)&&when>0&&when<=8.64e15?new Date(when).toISOString():'';
        return {id,from:safeHeader(msg,'from'),subject:safeHeader(msg,'subject'),date,files};
      }catch(e){if(e instanceof GoogleMailError&&e.status===404)return null;throw e;}
    }));
    if(!await stillConnected(sql,t,config,valid.grant))return res.status(409).json({error:'Se desconectó el buzón.'});
    return res.json({messages:messages.filter(Boolean)});
  }));

  app.post(ROOT+'/attachment',scoped(async(req,res,t,config,sql)=>{
    const messageId=req.body?.messageId,attachmentId=req.body?.attachmentId;
    if(!validProviderId(messageId)||!validProviderId(attachmentId))return res.status(400).json({error:'Selecciona un adjunto.'});
    const valid=await access(sql,t,config);
    if(!valid)return res.status(409).json({error:'El buzón de cobranza no está conectado.'});
    const msg=await getMessage(valid.token,messageId);
    if(msg.id!==messageId||!checkLabel(msg,valid.grant))return res.status(404).json({error:'El mensaje no pertenece a la etiqueta de cobranza.'});
    const selected=receiptAttachments(msg.payload).find(x=>x.id===attachmentId);
    if(!selected)return res.status(404).json({error:'No se encontró un comprobante válido en el mensaje.'});
    const data=await googleMail<{data?:string}>(network,valid.token,
      'messages/'+encodeURIComponent(messageId)+'/attachments/'+encodeURIComponent(attachmentId));
    const bytes=checkedProofBytes(data.data,selected.mime,selected.size);
    if(!bytes)return res.status(422).json({error:'El archivo no coincide con el tipo o tamaño indicado.'});
    if(!await stillConnected(sql,t,config,valid.grant))return res.status(409).json({error:'Se desconectó el buzón.'});
    return res.set('X-Content-Type-Options','nosniff').type(selected.mime).attachment(selected.name).type(selected.mime).send(bytes);
  }));
}
