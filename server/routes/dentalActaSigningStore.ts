import { createHash,createHmac,randomBytes,randomInt,randomUUID } from 'node:crypto';
import type { getNeonSql } from '../db.ts';
type Sql=NonNullable<ReturnType<typeof getNeonSql>>;
export const actaToken=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v);
export const actaCode=(v:unknown):v is string=>typeof v==='string'&&/^\d{6}$/.test(v);
export const actaHash=(v:string)=>createHash('sha256').update(v).digest('hex');
export const codeHash=(key:string,token:string,code:string)=>createHmac('sha256',key).update(token+':'+code).digest('hex');
export function credentials(key:string) {
 const token=randomBytes(32).toString('base64url'), code=String(randomInt(1_000_000)).padStart(6,'0');
 return {token,code,digest:actaHash(token),secret:codeHash(key,token,code)};
}
export function signingKey(env:NodeJS.ProcessEnv=process.env){
 const k=env.NEXOSS_DENTAL_ACTA_OTP_KEY;
 return env.NEXOSS_DENTAL_ACTA_SIGNING_ENABLED==='true'&&typeof k==='string'&&/^[0-9a-f]{64}$/i.test(k)?k:null;
}
export function signingCompanyIds(env:NodeJS.ProcessEnv=process.env):string[] {
 return (env.NEXOSS_DENTAL_ACTA_COMPANY_IDS||'').split(',').map(x=>x.trim()).filter(x=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x));
}
export function companySigningKey(company:string, env:NodeJS.ProcessEnv=process.env){
 return signingCompanyIds(env).includes(company)?signingKey(env):null;
}
export type ActaTrace=number[][][];
export function validateTrace(input:unknown):ActaTrace|null{
 if(!Array.isArray(input)||!input.length||input.length>24)return null;
 let count=0,distance=0;
 for(const stroke of input){
  if(!Array.isArray(stroke)||!stroke.length||stroke.length>1000)return null;
  for(let i=0;i<stroke.length;i++){
   const p=stroke[i];if(!Array.isArray(p)||p.length!==2||!p.every(v=>typeof v==='number'&&Number.isInteger(v)&&v>=0&&v<=1000))return null;
   if(++count>2200)return null;
   if(i>0)distance+=Math.hypot(p[0]-stroke[i-1][0],p[1]-stroke[i-1][1]);
  }
 }
 return count>=5&&distance>=45?input:null;
}
export async function initializeDentalActaSigning(sql:Sql){
 await sql`CREATE TABLE IF NOT EXISTS health_dental_acta_signing(
   company_id varchar(64) NOT NULL, patient_id varchar(64) NOT NULL, revision integer NOT NULL,
   id uuid NOT NULL, issuer_id varchar(128) NOT NULL, mode text NOT NULL CHECK(mode IN ('clinic','remote')),
   token_digest char(64) UNIQUE NOT NULL, code_digest char(64) NOT NULL,
   review_html text NOT NULL, review_digest char(64) NOT NULL, attempts integer NOT NULL DEFAULT 0,
   review_session_digest char(64), review_session_expires timestamptz,
   created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
   consumed_at timestamptz, revoked_at timestamptz, signature jsonb,
   PRIMARY KEY(company_id,patient_id,revision), UNIQUE(company_id,id),
   FOREIGN KEY(company_id,patient_id,revision) REFERENCES health_dental_plan_versions(company_id,patient_id,revision)
 )`;
 await sql`CREATE OR REPLACE FUNCTION expire_old_dental_acta_links() RETURNS trigger LANGUAGE plpgsql AS $acta$
 BEGIN
   UPDATE health_dental_acta_signing SET revoked_at=now(),review_session_digest=NULL,review_session_expires=NULL
   WHERE company_id=NEW.company_id AND patient_id=NEW.patient_id AND revision<NEW.revision
     AND consumed_at IS NULL AND revoked_at IS NULL;
   RETURN NEW;
 END;
 $acta$`;
 await sql`DO $acta$ BEGIN
   CREATE TRIGGER dental_acta_version_superseded AFTER INSERT ON health_dental_plan_versions
   FOR EACH ROW EXECUTE FUNCTION expire_old_dental_acta_links();
 EXCEPTION WHEN duplicate_object THEN NULL;
 END; $acta$`;
}
export async function issueActa(sql:Sql,v:{company:string;patient:string;revision:number;issuer:string;mode:'clinic'|'remote';html:string;digest:string;secret:string}){
 const [row]=await sql`INSERT INTO health_dental_acta_signing (company_id,patient_id,revision,id,issuer_id,mode,token_digest,code_digest,review_html,review_digest,expires_at)
  SELECT company_id,patient_id,revision,${randomUUID()}::uuid,${v.issuer},${v.mode},${v.digest},${v.secret},${v.html},${actaHash(v.html)},now()+make_interval(mins=>${v.mode==='clinic'?10:30}::integer)
  FROM health_dental_plan_versions p WHERE p.company_id=${v.company} AND p.patient_id=${v.patient} AND p.revision=${v.revision} AND p.author_id=${v.issuer}
   AND NOT EXISTS(SELECT 1 FROM health_dental_plan_versions n WHERE n.company_id=p.company_id AND n.patient_id=p.patient_id AND n.revision>p.revision)
  ON CONFLICT (company_id,patient_id,revision) DO UPDATE SET
    id=excluded.id, issuer_id=excluded.issuer_id,mode=excluded.mode,token_digest=excluded.token_digest,code_digest=excluded.code_digest,
    review_html=excluded.review_html,review_digest=excluded.review_digest,expires_at=excluded.expires_at,created_at=now(),
    attempts=0,revoked_at=NULL,review_session_digest=NULL,review_session_expires=NULL
  WHERE health_dental_acta_signing.consumed_at IS NULL AND
    (health_dental_acta_signing.revoked_at IS NOT NULL OR health_dental_acta_signing.expires_at<=now())
  RETURNING id,expires_at`;
 return row??null;
}
export async function revokeActa(sql:Sql,company:string,patient:string,revision:number,issuer:string,id?:string){
 const rows=await sql`UPDATE health_dental_acta_signing SET revoked_at=now(),review_session_digest=NULL,review_session_expires=NULL
   WHERE company_id=${company} AND patient_id=${patient} AND revision=${revision} AND issuer_id=${issuer}
    AND (${id??null}::uuid IS NULL OR id=${id??null}::uuid) AND consumed_at IS NULL AND revoked_at IS NULL RETURNING id`;
 return !!rows[0];
}
export async function unlockActa(sql:Sql,company:string,digest:string,codeDigest:string){
 const session=randomBytes(32).toString('base64url');
 const [row]=await sql`UPDATE health_dental_acta_signing a SET attempts=a.attempts+1,
   review_session_digest=CASE WHEN a.code_digest=${codeDigest} THEN ${actaHash(session)} ELSE NULL END,
   review_session_expires=CASE WHEN a.code_digest=${codeDigest} THEN least(a.expires_at,now()+interval '8 minutes') ELSE NULL END
  WHERE a.company_id=${company} AND a.token_digest=${digest} AND a.attempts<5 AND a.revoked_at IS NULL AND a.consumed_at IS NULL AND a.expires_at>now()
    AND a.review_session_digest IS NULL
    AND NOT EXISTS(SELECT 1 FROM health_dental_plan_versions n WHERE n.company_id=a.company_id AND n.patient_id=a.patient_id AND n.revision>a.revision)
  RETURNING CASE WHEN code_digest=${codeDigest} THEN review_html ELSE NULL END AS html,
   CASE WHEN code_digest=${codeDigest} THEN review_digest ELSE NULL END AS digest`;
 return row?.html?{html:String(row.html),digest:String(row.digest),session}:null;
}
export async function completeActa(sql:Sql,company:string,digest:string,session:string,reviewDigest:string,trace:ActaTrace){
 const [row]=await sql`UPDATE health_dental_acta_signing a
  SET consumed_at=now(),signature=${JSON.stringify(trace)}::jsonb,review_session_digest=NULL,review_session_expires=NULL
  WHERE a.company_id=${company} AND a.token_digest=${digest} AND a.review_session_digest=${actaHash(session)}
    AND a.review_digest=${reviewDigest} AND a.revoked_at IS NULL AND a.consumed_at IS NULL AND now()<a.review_session_expires AND now()<a.expires_at
    AND NOT EXISTS(SELECT 1 FROM health_dental_plan_versions n WHERE n.company_id=a.company_id AND n.patient_id=a.patient_id AND n.revision>a.revision)
  RETURNING consumed_at`;
 return row??null;
}
export async function actaStatus(sql:Sql,company:string,patient:string,revision:number){
 const [row]=await sql`SELECT mode,expires_at,consumed_at,revoked_at,attempts FROM health_dental_acta_signing
  WHERE company_id=${company} AND patient_id=${patient} AND revision=${revision}`;
 return row??null;
}
export async function readSignedActa(sql:Sql,company:string,patient:string,revision:number){
 const [row]=await sql`SELECT review_html,review_digest,signature,mode,consumed_at FROM health_dental_acta_signing
  WHERE company_id=${company} AND patient_id=${patient} AND revision=${revision} AND consumed_at IS NOT NULL`;
 return row??null;
}
