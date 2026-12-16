import { once } from 'node:events';
import express from 'express';
import assert from 'node:assert/strict';
import test from 'node:test';
import { requireTenantRole, tenantStorageContext, type TenantAuthenticatedRequest, type TenantStorageContext } from '../multiempresa/companyAccess.ts';
import { registerSharedContactsRoutes } from './sharedContactsRoutes.ts';
import { registerCustomerOrderRoutes } from './customerOrderRoutes.ts';

test('order entry points search only this company and persist product IDs without mutating stock', async t => {
  const modulePath=process.env.ORDER_PICKER_TEST_PGLITE;
  if(!modulePath) {t.skip('requires disposable PostgreSQL fixture');return;}
  const { PGlite }=await import(modulePath);
  const control=new PGlite(), storeA=new PGlite(), storeB=new PGlite();
  const app=express();
  const runSql=(db:typeof storeA)=>
    async (strings:TemplateStringsArray,...params:unknown[]) => (await db.query(
      strings.reduce((acc,part,index)=>index ? acc+'$'+index+part : part,''),params,
    )).rows;
  try {
    await control.exec(`
      CREATE TABLE platform_users (id text, auth_provider text, auth_subject text);
      CREATE TABLE company_memberships (user_id text, company_id text, status text);
      CREATE TABLE platform_companies (id text, status text);
      CREATE TABLE company_subscriptions (company_id text, status text, current_period_end timestamptz, plan_id text);
      CREATE TABLE platform_plans (id text, active boolean);
      CREATE TABLE platform_shared_contacts (id text, name text, surname text, trade_name text,
        document_display text, document_normalized text, phone text, fiscal_address text);
      CREATE TABLE company_shared_contact_relations (company_id text, contact_id text, contact_type text);
      INSERT INTO platform_users VALUES ('actor','firebase','verified-actor');
      INSERT INTO platform_companies VALUES ('fixture-a','active'),('fixture-b','active');
      INSERT INTO company_memberships VALUES ('actor','fixture-a','active'),('actor','fixture-b','active');
      INSERT INTO platform_plans VALUES ('plan',true);
      INSERT INTO company_subscriptions VALUES
        ('fixture-a','active',NOW() + interval '1 day','plan'),('fixture-b','active',NOW() + interval '1 day','plan');
      INSERT INTO platform_shared_contacts VALUES
        ('client-a','Central Santo Tomé Ficticio C.A.','','Central Santo Tomé','J-50012345-1','J500123451','00000001','Dirección de cliente A'),
        ('client-b','Santo Tomé Otra Empresa','','','J-50001666-2','J500016662','00000002','Dirección de cliente B'),
        ('supplier-a','Proveedor Santo Tomé','','','J-50001888-5','J500018885','00000004','Proveedor');
      INSERT INTO company_shared_contact_relations VALUES
        ('fixture-a','client-a','cliente'),('fixture-b','client-b','cliente'),('fixture-a','supplier-a','proveedor');
    `);
    for(const db of [storeA,storeB])await db.exec(`
      CREATE TABLE shoe_products(id text PRIMARY KEY, nombre text, sku text, talla text, activo boolean,
        clasificacion_inventario text, stock int);
    `);
    await storeA.exec(`INSERT INTO shoe_products VALUES
      ('yog-150','Yogur natural','YOG-150','150 g',true,'Productos terminados',18),
      ('yog-kg','Yogur natural','YOG-1KG','1 kg',true,'Productos terminados',0),
      ('yog-mp','Yogur en proceso','YOG-MP','',true,'Materia prima',100),
      ('yog-old','Yogur viejo','YOG-OLD','',false,'Productos terminados',100),
      ('yog-mix','Yogur en mezcla','YOG-MEZCLA','',true,'Productos en proceso',100)`);
    await storeB.exec(`INSERT INTO shoe_products VALUES
      ('yog-b','Yogur otra empresa','YOG-OTRA','',true,'Productos terminados',10)`);
    // Older production catalogs do not have an activo column at all.
    await storeB.exec('ALTER TABLE shoe_products DROP COLUMN activo');
    app.use(express.json());
    app.use((req,_res,next)=>{
      const scope:TenantStorageContext={companyId:req.get('X-Company-Id')??'fixture-a',uid:'verified-actor',industryTemplate:'food_manufacturing',
        role:req.get('X-Fixture-Role')==='cashier'?'cashier':'owner'};
      (req as TenantAuthenticatedRequest).tenant=scope;
      tenantStorageContext.run(scope,next);
    });
    registerSharedContactsRoutes(app,{orderPickersEnabled:id=>['fixture-a','fixture-b','fixture-c'].includes(id),controlPlane:()=>({connect:async()=>({
      query:(sql:string, params:unknown[])=>control.query(sql,params), release(){},
    })} as never)});
    registerCustomerOrderRoutes(app,{orderPickersEnabled:id=>id==='fixture-a'||id==='fixture-b',getNeonSql:()=>runSql(tenantStorageContext.getStore()?.companyId==='fixture-a'?storeA:storeB),
      adminOnly:requireTenantRole('owner','admin')});
    const server=app.listen(0,'127.0.0.1');
    try {
      await once(server,'listening');
      const addr=server.address(); assert.ok(addr && typeof addr!=='string'); const port=addr.port;
      async function request(path:string, companyId='fixture-a', opts?:{body?:unknown;cashier?:boolean}){
        const headers:Record<string,string>={'X-Company-Id':companyId};
        if(opts?.cashier)headers['X-Fixture-Role']='cashier';
        if(opts?.body)headers['Content-Type']='application/json';
        const res=await fetch(`http://127.0.0.1:${port}/api/customer-orders${path}`,{
          headers,method:opts?.body?'POST':'GET',body:opts?.body?JSON.stringify(opts.body):undefined,
        });
        return {status:res.status,body:await res.json(),cacheControl:res.headers.get('Cache-Control')};
      }

      const suggestions=await request('/customer-suggestions?q=Santo%20Tome');
      assert.equal(suggestions.status,200);
      assert.equal(suggestions.cacheControl,'no-store');
      assert.deepEqual(suggestions.body.customers,[{id:'client-a',name:'Central Santo Tomé Ficticio C.A.',document:'J-50012345-1'}]);
      assert.deepEqual((await request('/customer-suggestions?q=j-50012345-1')).body.customers,suggestions.body.customers);
      assert.deepEqual((await request('/customer-suggestions?q=%25%25')).body.customers,[]);
      assert.deepEqual((await request('/customer-suggestions?q=santo','fixture-b')).body.customers.map((p:any)=>p.id),['client-b']);
      assert.equal((await request('/customer-suggestions/client-b')).status,404);
      assert.equal((await request('/customer-suggestions/supplier-a')).status,404);
      assert.equal((await request('/customer-suggestions?q=santo','fixture-a',{cashier:true})).status,403);
      assert.equal((await request('/customer-suggestions?q=santo','fixture-c')).status,403);
      assert.equal((await request('/customer-suggestions?q=santo','fixture-d')).status,404);
      assert.equal((await request('/products?q=yogur','fixture-d')).status,404);
      assert.deepEqual((await request('/customer-suggestions/client-a')).body.customer,{
        id:'client-a',name:'Central Santo Tomé Ficticio C.A.',document:'J-50012345-1',phone:'00000001',address:'Dirección de cliente A',
      });

      const products=(await request('/products?q=yogur')).body.products;
      assert.deepEqual(products.map((p:any)=>p.id).sort(),['yog-150','yog-kg']);
      assert.deepEqual((await request('/products')).body.products.map((p:any)=>p.id).sort(),['yog-150','yog-kg']);
      assert.deepEqual((await request('/products?q=150%20g')).body.products.map((p:any)=>p.id),['yog-150']);
      assert.deepEqual((await request('/products?q=YOG-1KG')).body.products.map((p:any)=>p.id),['yog-kg']);
      assert.deepEqual((await request('/products?q=yogur','fixture-b')).body.products.map((p:any)=>p.id),['yog-b']);
      assert.equal((await request('/products?q=yogur','fixture-a',{cashier:true})).status,403);

      for(const productId of ['yog-b','yog-mp','yog-old','yog-mix']){
        assert.equal((await request('','fixture-a',{body:{customerName:'Ficticio',items:[{productId,name:'Manual',quantity:3}]}})).status,400);
      }
      const created=await request('','fixture-a',{body:{
        customerName:'Ficticio',customerAddress:'Dirección de cliente A',branchName:'Sucursal 2',branchAddress:'Otra dirección',
        items:[{productId:'yog-150',name:'Esto no se debe guardar',sku:'SKU falso',quantity:3},{name:'Línea manual',quantity:2}],
      }});
      assert.equal(created.status,201);
      assert.equal(created.body.order.branch_address,'Otra dirección');
      assert.deepEqual(created.body.order.items.map((p:any)=>[p.productId,p.name,p.sku,p.quantity]),[
        ['yog-150','Yogur natural · 150 g','YOG-150',3],['','Línea manual','',2],
      ]);
      const legacyOrder=await request('','fixture-b',{body:{
        customerName:'Pedido de prueba',items:[{productId:'yog-b',name:'Nombre enviado',quantity:2}],
      }});
      assert.equal(legacyOrder.status,201);
      assert.equal(legacyOrder.body.order.items[0].name,'Yogur otra empresa');
      assert.equal((await request('')).body.orders.length,1);
      assert.deepEqual((await storeA.query("SELECT stock FROM shoe_products WHERE id='yog-150'")).rows,[{stock:18}]);
    }finally{
      await new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve()));
    }
  }finally {
    await Promise.all([control.close(),storeA.close(),storeB.close()]);
  }
});

test('production eligibility covers established manufacturing orders without activating other companies', async t=>{
  const modulePath=process.env.ORDER_PICKER_TEST_PGLITE;
  if(!modulePath){t.skip('requires disposable PostgreSQL test engine');return;}
  const {PGlite}=await import(modulePath);
  const {companyHasOrderPickers}=await import('./orderProductsCatalog.ts');
  const local=new PGlite();
  const sql=async(a:TemplateStringsArray,...items:unknown[])=>{
    const q=a.reduce((s,p,i)=>i?s+'$'+i+p:p,'');
    return (await local.query(q,items)).rows;
  };
  const other={companyId:'factory-test',industryTemplate:'manufacturing'};
  try{
    assert.equal(await companyHasOrderPickers({companyId:'d20b38eb-6cea-4b5f-85f1-b89b084e3a44',industryTemplate:'food_manufacturing'},sql),true);
    assert.equal(await companyHasOrderPickers(other,sql),false);
    await local.exec('CREATE TABLE nexoss_customer_orders(id text PRIMARY KEY)');
    assert.equal(await companyHasOrderPickers(other,sql),false);
    await local.exec("INSERT INTO nexoss_customer_orders(id) VALUES ('existing-test')");
    assert.equal(await companyHasOrderPickers(other,sql),true);
    assert.equal(await companyHasOrderPickers({...other,industryTemplate:'food_manufacturing'},sql),true);
    assert.equal(await companyHasOrderPickers({...other,industryTemplate:'health'},sql),false);
  }finally{await local.close();}
});
