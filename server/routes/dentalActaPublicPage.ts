import {createHash} from 'node:crypto';
const script=String.raw`
'use strict';
const get=id=>document.getElementById(id);
const message=text=>{get('message').textContent=text};
const link=location.hash.slice(1).match(/^([a-f0-9-]{36})[.]([A-Za-z0-9_-]{43})$/);
history.replaceState(null,'',location.pathname);
let reviewing=null,strokes=[],active=null,busy=false,pointCount=0;
const canvas=get('signature'), ctx=canvas.getContext('2d');
ctx.lineWidth=3;ctx.lineJoin='round';ctx.lineCap='round';ctx.strokeStyle='#172d3c';
const draw=()=>{ctx.clearRect(0,0,canvas.width,canvas.height);for(const stroke of strokes){
 if(!stroke.length)continue;ctx.beginPath();ctx.moveTo(stroke[0][0]*.6,stroke[0][1]*.22);
 for(const p of stroke.slice(1))ctx.lineTo(p[0]*.6,p[1]*.22);ctx.stroke();
}};
const coord=e=>{const r=canvas.getBoundingClientRect();return [Math.round(1000*Math.max(0,Math.min(1,(e.clientX-r.left)/r.width))),Math.round(1000*Math.max(0,Math.min(1,(e.clientY-r.top)/r.height)))]};
canvas.addEventListener('pointerdown',e=>{
 if(active||busy||strokes.length>=24||pointCount>=2200)return;e.preventDefault();
 canvas.setPointerCapture(e.pointerId);active={id:e.pointerId,stroke:[coord(e)]};strokes.push(active.stroke);pointCount++;
});
canvas.addEventListener('pointermove',e=>{
 if(!active||e.pointerId!==active.id||pointCount>=2200||active.stroke.length>=1000)return;
 const p=coord(e),prior=active.stroke[active.stroke.length-1];if(Math.hypot(p[0]-prior[0],p[1]-prior[1])<3)return;
 active.stroke.push(p);pointCount++;draw();
});
for(const evt of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(evt,e=>{if(active?.id===e.pointerId)active=null});
get('clear').onclick=()=>{strokes=[];pointCount=0;active=null;draw()};
async function api(path,payload){
 const result=await fetch('/api/public/dental-acta/'+path,{method:'POST',credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',headers:{'Content-Type':'application/json'},body:JSON.stringify({company:link[1],token:link[2],...payload})});
 const data=await result.json();if(!result.ok)throw Error(data.error||'No se pudo completar.');return data;
}
if(!link){get('unlock').hidden=true;message('El enlace está incompleto. Ábrelo desde el mensaje original o vuelve a escanear el QR.');}
get('unlock').addEventListener('submit',async e=>{
 e.preventDefault();if(busy||!link)return;busy=true;get('unlockBtn').disabled=true;message('Verificando…');
 try{
  const field=get('code');reviewing=await api('review',{code:field.value.trim()});field.value='';
  get('document').srcdoc=reviewing.html;get('unlock').hidden=true;get('review').hidden=false;
  message('Verificación completada. Revisa el documento antes de firmar.');get('reviewTitle').focus();
 }catch(e){message(e.message||'No se pudo verificar.');}
 finally{busy=false;get('unlockBtn').disabled=false;}
});
get('submit').addEventListener('submit',async e=>{
 e.preventDefault();if(busy||!reviewing||!get('understood').checked)return;
 if(pointCount<5){message('Dibuja tu firma antes de confirmar.');return;}
 busy=true;get('submitBtn').disabled=true;message('Guardando firma…');
 try{
  await api('sign',{session:reviewing.session,reviewDigest:reviewing.digest,accepted:true,trace:strokes});
  reviewing=null;strokes=[];draw();get('document').srcdoc='';get('review').hidden=true;
  message('Firma registrada. La clínica puede darte una copia de esta acta. Esto no autoriza un tratamiento.');
 }catch(e){message(e.message||'No se pudo confirmar. Pide a la clínica que revise el estado.');}
 finally{busy=false;get('submitBtn').disabled=false;}
});
`;
export const actaPublicCsp="default-src 'none'; script-src 'sha256-"+createHash('sha256').update(script).digest('base64')+"'; connect-src 'self'; style-src 'unsafe-inline'; img-src data:; frame-src 'self' about:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
export const signedActaCsp="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
export const actaPublicPage=`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><meta name="referrer" content="no-referrer"><title>Firma del acta | NEXOSS</title><style>
 :root{color-scheme:light}*{box-sizing:border-box}body{font:16px/1.5 system-ui,sans-serif;color:#13293c;background:#f2f7f7;margin:0}main{max-width:720px;margin:auto;padding:1rem}h1{font-size:1.65rem}h2{font-size:1.15rem}.card{border:1px solid #bed3d0;border-radius:12px;padding:1rem;background:#fff;margin:.8rem 0}input,button{font:inherit;padding:.55rem;border-radius:7px;border:1px solid #5d7e83}input[type=text]{display:block;width:min(100%,14rem);margin:.35rem 0}button{background:#11645d;color:#fff;border:0;font-weight:bold;cursor:pointer}button.secondary{background:#e6f0ef;color:#123}button:disabled{opacity:.6}iframe{width:100%;height:53vh;border:1px solid #bfcfce;background:#fff}canvas{width:100%;height:min(28vh,220px);min-height:130px;display:block;background:#fff;border:1px dashed #617d7e;touch-action:none;margin:.5rem 0}label.check{display:block;margin:.8rem 0}#message{background:#deefed;padding:.8rem;border-radius:8px}small{color:#41636a}
 </style></head><body><main><h1>Firma del acta</h1><p id="message" role="status">Escribe el código que te indicó la clínica.</p>
 <form class="card" id="unlock"><label for="code">Código de un solo uso</label><input id="code" type="text" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" autocomplete="one-time-code" required><button id="unlockBtn">Abrir acta</button></form>
 <section id="review" class="card" hidden><h2 id="reviewTitle" tabindex="-1">Revisa el acta de conocimiento</h2><iframe id="document" sandbox title="La versión exacta que vas a firmar" referrerpolicy="no-referrer"></iframe>
 <form id="submit"><h2>Dibuja tu firma con el dedo</h2><canvas id="signature" width="600" height="220" aria-label="Espacio para dibujar la firma"></canvas><button type="button" class="secondary" id="clear">Borrar firma</button>
 <label class="check"><input id="understood" type="checkbox" required> Revisé esta versión y quiero firmar el acta de conocimiento. Esto no autoriza un tratamiento.</label><small>Firma electrónica no certificada. Si no puedes dibujarla, la clínica puede darte el acta para firmar en papel.</small><br><button id="submitBtn">Confirmar firma</button></form></section>
 </main><script>${script}</script></body></html>`;
