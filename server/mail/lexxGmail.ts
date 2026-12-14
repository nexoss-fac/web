import {createCipheriv,createDecipheriv,createHash,randomBytes} from 'node:crypto';

export const GMAIL_READ_SCOPE='https://www.googleapis.com/auth/gmail.readonly';
export const GMAIL_RETURN_PATH='/lexx/gmail/return';
export const RECEIPT_LABEL='Cobranza Lexx';
export const MAX_PROOF_BYTES=5*1024*1024;
const TOKEN_URL='https://oauth2.googleapis.com/token';
const GMAIL_API='https://gmail.googleapis.com/gmail/v1/users/me/';
const COMPANY=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const ADDRESS=/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
export const validProviderId=(s:unknown):s is string=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,2048}$/.test(s);
export const sha256=(s:string)=>createHash('sha256').update(s).digest('hex');
export const pkceChallenge=(s:string)=>createHash('sha256').update(s).digest('base64url');

export function gmailPilotConfig(companyId:string,env:Record<string,string|undefined>=process.env){
  if(env.NEXOSS_LEXX_GMAIL_ENABLED!=='true'||!COMPANY.test(companyId))return null;
  try{
    const map=JSON.parse(env.NEXOSS_LEXX_GMAIL_MAILBOXES||'{}');
    if(!map||Array.isArray(map)||typeof map!=='object')return null;
    const findEmail=(value:unknown)=>typeof value==='string'?value.trim().toLowerCase():'';
    const mailbox=findEmail(map[companyId]);
    if(!ADDRESS.test(mailbox)||mailbox.length>254||Object.values(map).filter(v=>findEmail(v)===mailbox).length!==1)return null;
    const clientId=env.NEXOSS_LEXX_GMAIL_CLIENT_ID,secret=env.NEXOSS_LEXX_GMAIL_CLIENT_SECRET;
    const keyRaw=env.NEXOSS_LEXX_GMAIL_TOKEN_KEY||'',key=Buffer.from(keyRaw,'base64');
    const redirect=new URL(env.NEXOSS_LEXX_GMAIL_REDIRECT_URI||'');
    if(!clientId||!secret||!/^\S+$/.test(clientId)||key.length!==32||key.toString('base64')!==keyRaw||
      redirect.protocol!=='https:'||redirect.pathname!==GMAIL_RETURN_PATH||redirect.search||redirect.hash||redirect.username||redirect.password)return null;
    return {mailbox,clientId,secret,key,redirect:redirect.href};
  }catch{return null;}
}
export type GmailPilotConfig=NonNullable<ReturnType<typeof gmailPilotConfig>>;

export const tokenContext=(company:string,mailbox:string)=>'lexx-gmail:v1:'+company+':'+mailbox;
export function sealGoogleSecret(value:string,key:Buffer,context:string){
  const iv=randomBytes(12);
  const c=createCipheriv('aes-256-gcm',key,iv);
  c.setAAD(Buffer.from(context));
  const result=Buffer.concat([c.update(value,'utf8'),c.final()]);
  return [iv,c.getAuthTag(),result].map(x=>x.toString('base64url')).join('.');
}
export function openGoogleSecret(sealed:string,key:Buffer,context:string){
  const chunks=sealed.split('.').map(s=>Buffer.from(s,'base64url'));
  if(chunks.length!==3||chunks[0].length!==12||chunks[1].length!==16)throw Error('invalid encrypted value');
  const c=createDecipheriv('aes-256-gcm',key,chunks[0]);c.setAAD(Buffer.from(context));c.setAuthTag(chunks[1]);
  return Buffer.concat([c.update(chunks[2]),c.final()]).toString('utf8');
}
export function googleConsentUrl(config:GmailPilotConfig,state:string,verifier:string){
  const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search=new URLSearchParams({client_id:config.clientId,redirect_uri:config.redirect,response_type:'code',
    scope:GMAIL_READ_SCOPE,access_type:'offline',prompt:'consent select_account',login_hint:config.mailbox,
    state,code_challenge:pkceChallenge(verifier),code_challenge_method:'S256'}).toString();
  return url.href;
}
export function safeReceiptSearch(value:unknown){
  if(typeof value!=='string')return null;
  const text=value.normalize('NFKC').trim().replace(/\s+/g,' ');
  if(text.length<3||text.length>90||!/^[\p{L}\p{M}\d ._-]+$/u.test(text))return null;
  return 'has:attachment newer_than:180d "'+text+'"';
}
export class GoogleMailError extends Error{readonly status:number;constructor(status:number){super('Google Gmail rejected request');this.status=status;}}
type GoogleToken={access_token?:string;refresh_token?:string;scope?:string;token_type?:string};
async function googleJson<T>(fetcher:typeof fetch,url:string,init:RequestInit={}){
  const resp=await fetcher(url,{...init,redirect:'error',signal:AbortSignal.timeout(9000)});
  if(!resp.ok)throw new GoogleMailError(resp.status);
  return resp.json() as Promise<T>;
}
export function exchangeGoogleCode(fetcher:typeof fetch,config:GmailPilotConfig,code:string,verifier:string){
  return googleJson<GoogleToken>(fetcher,TOKEN_URL,{method:'POST',
    body:new URLSearchParams({client_id:config.clientId,client_secret:config.secret,grant_type:'authorization_code',
      redirect_uri:config.redirect,code_verifier:verifier,code})});
}
export function refreshGoogleToken(fetcher:typeof fetch,config:GmailPilotConfig,refresh:string){
  return googleJson<GoogleToken>(fetcher,TOKEN_URL,{method:'POST',
    body:new URLSearchParams({client_id:config.clientId,client_secret:config.secret,grant_type:'refresh_token',refresh_token:refresh})});
}
export async function revokeGoogleToken(fetcher:typeof fetch,refresh:string){
  const res=await fetcher('https://oauth2.googleapis.com/revoke',{method:'POST',body:new URLSearchParams({token:refresh}),
    redirect:'error',signal:AbortSignal.timeout(9000)});
  return res.ok;
}
export function googleMail<T>(fetcher:typeof fetch,token:string,path:string,params?:URLSearchParams){
  return googleJson<T>(fetcher,GMAIL_API+path+(params?'?'+params.toString():''),{headers:{Authorization:'Bearer '+token}});
}
type Part={filename?:string;mimeType?:string;body?:{attachmentId?:string;size?:number};parts?:Part[];headers?:{name:string;value:string}[]};
export type GoogleMessage={id:string;labelIds?:string[];internalDate?:string;payload?:Part;};
export const validProofType=(mime?:string)=>mime==='application/pdf'||mime==='image/jpeg'||mime==='image/png';
export function receiptAttachments(part?:Part){
  const found:{id:string;name:string;mime:string;size:number}[]=[];
  const visit=(p:Part,depth:number)=>{
    if(depth>8||found.length>=10)return;
    const id=p.body?.attachmentId,name=p.filename||'',size=Number(p.body?.size);
    if(validProviderId(id)&&validProofType(p.mimeType)&&Number.isSafeInteger(size)&&size>0&&size<=MAX_PROOF_BYTES){
      found.push({id,name:name.replace(/[\\/\p{Cc}\p{Cf}]/gu,'_').slice(0,160)||'comprobante',mime:p.mimeType!,size});
    }
    for(const child of (p.parts||[]).slice(0,50))visit(child,depth+1);
  };
  if(part)visit(part,0);
  return found;
}
export function checkedProofBytes(input:unknown,mime:string,size:number){
  if(typeof input!=='string'||input.length>Math.ceil(MAX_PROOF_BYTES*4/3)+4||!/^[A-Za-z0-9_-]+={0,2}$/.test(input))return null;
  const bytes=Buffer.from(input,'base64url');
  if(bytes.length!==size||bytes.length===0||bytes.length>MAX_PROOF_BYTES)return null;
  if(mime==='application/pdf'&&bytes.subarray(0,5).toString('ascii')==='%PDF-')return bytes;
  if(mime==='image/png'&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return bytes;
  if(mime==='image/jpeg'&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return bytes;
  return null;
}
