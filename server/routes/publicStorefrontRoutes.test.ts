import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicStorefrontHandler, createStorefrontImageHandler, mapStorefrontProducts } from './publicStorefrontRoutes.ts';

function response() {
  return { statusCode: 200, headers: {} as Record<string,string>, body: undefined as any,
    setHeader(name:string,value:string){this.headers[name]=value;return this;},
    status(code:number){this.statusCode=code;return this;},
    json(body:any){this.body=body;return this;},
    type(content:string){this.headers['Content-Type']=content;return this;},
    send(body:any){this.body=body;return this;},end(){return this;} };
}
function request(auth?:string,ip='127.0.0.1') {
  return {method:'GET',ip,socket:{remoteAddress:ip},get:(name:string)=>name.toLowerCase()==='authorization'?auth:undefined} as any;
}
const tenant={companyId:'makd-company-id',companyName:'MAKD SHOP',secretReference:'render-env:MAKD_DATABASE_URL',encryptedConnectionSecret:null};
const config={token:'x'.repeat(48),companyId:tenant.companyId};

test('rechaza petición sin credencial antes de consultar el control plane',async()=>{
 let called=false;const handler=createPublicStorefrontHandler({getConfig:()=>config,findTenant:async()=>{called=true;return tenant;},getConnectionString:async()=>'',loadProductRows:async()=>[]});
 const res=response();await handler(request(),res as any);assert.equal(res.statusCode,401);assert.equal(called,false);
});
test('solo expone la empresa MAKD configurada y responde contrato de catálogo',async()=>{
 const handler=createPublicStorefrontHandler({getConfig:()=>config,findTenant:async()=>tenant,getConnectionString:async()=> 'postgres://tenant',loadProductRows:async()=>[
  {id:'p-38',nombre:'Runner X',marca:'Marca',modelo:'Runner X',categoria:'Zapatos',talla:'38',sku:'RX-38',precio:'75.00',stock:'2',color:'Negro'},
  {id:'p-39',nombre:'Runner X',marca:'Marca',modelo:'Runner X',categoria:'Zapatos',talla:'39',sku:'RX-39',precio:'75.00',stock:'1',color:'Negro'},
 ]});
 const res=response();await handler(request('Bearer '+'x'.repeat(48)),res as any);
 assert.equal(res.statusCode,200);assert.equal(res.body.company,'MAKD SHOP');assert.equal(res.body.count,1);assert.equal(res.body.products[0].stock,3);assert.equal(res.body.products[0].variants.length,2);
});
test('no entrega datos si el tenant no corresponde a MAKD SHOP',async()=>{
 const handler=createPublicStorefrontHandler({getConfig:()=>config,findTenant:async()=>({...tenant,companyName:'OTRA EMPRESA'}),getConnectionString:async()=>'',loadProductRows:async()=>[]});
 const res=response();await handler(request('Bearer '+'x'.repeat(48)),res as any);assert.equal(res.statusCode,404);
});
test('agrupa variantes por modelo/color y excluye existencias agotadas',()=>{
 const products=mapStorefrontProducts([
  {id:'1',nombre:'Taco Pro',marca:'M',modelo:'Pro',color:'Verde',talla:'40',precio:80,stock:2},
  {id:'2',nombre:'Taco Pro',marca:'M',modelo:'Pro',color:'Verde',talla:'41',precio:80,stock:1},
  {id:'3',nombre:'Agotado',precio:10,stock:0},
 ]);
 assert.equal(products.length,1);assert.equal(products[0].stock,3);assert.equal(products[0].variants.length,2);
});

test('catálogo referencia las fotos alojadas sin incrustar datos base64', () => {
 const [p] = mapStorefrontProducts([{id:'shoe-36',nombre:'Producto',precio:48,stock:2,imagen_url:'nexoss-inline-photo'}]);
 assert.equal(p.image,'/api/public/storefront/image/shoe-36');
});

test('fotos exigen token, empresa MAKD y un identificador válido; nunca devuelven SVG', async () => {
 let calls=0;let content='data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=';
 const make = (company=tenant) => createStorefrontImageHandler({
  getConfig:()=>config,findTenant:async()=>company,getConnectionString:async()=> 'postgres://tenant',
  loadProductRows:async()=>[],loadProductImage:async(t,s,id)=>{assert.equal(t.companyId, tenant.companyId);assert.equal(id,'p-36');calls++;return content;},
 });
 const lookup=async (auth?:string,id='p-36',fn=make())=>{
  const res=response();await fn({...request(auth),params:{id}},res as any);return res;
 };
 const auth='Bearer '+'x'.repeat(48);
 assert.equal((await lookup()).statusCode,401);
 assert.equal((await lookup(auth,'..%2fsecret')).statusCode,404);
 assert.equal((await lookup(auth,'p-36',make({...tenant,companyName:'OTRA EMPRESA'}))).statusCode,404);
 assert.equal(calls,0);
 assert.equal((await lookup(auth)).statusCode,404);
 content='data:image/jpeg;base64,/9j/AA==';
 const ok=await lookup(auth);
 assert.equal(ok.statusCode,200);
 assert.equal(ok.headers['Content-Type'],'image/jpeg');
 assert.ok(Buffer.isBuffer(ok.body));
});
