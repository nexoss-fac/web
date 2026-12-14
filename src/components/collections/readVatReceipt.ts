import { parseVatReceiptDraft } from './vatReceiptDraft.ts';

const maxBytes=5*1024*1024;
const maxPages=3;
const maxSide=2600;
type PositionedText={str:string;transform:number[]};

export function vatReceiptFileKind(file:Pick<File,'name'|'size'|'type'>) {
  if(file.size<=0||file.size>maxBytes) return null;
  if(/\.pdf$/i.test(file.name)&&(!file.type||file.type==='application/pdf')) return 'pdf';
  if(/\.(?:png|jpe?g|webp)$/i.test(file.name)&&(!file.type||/^image\/(?:png|jpeg|webp)$/.test(file.type))) return 'image';
  return null;
}

export function layout(items:PositionedText[], viewport=[1,0,0,-1,0,0]) {
  const [a,b,c,d,e,f]=viewport;
  const projected=items.map(item=>{
    const [, , , , x,y]=item.transform;
    return {...item,transform:[0,0,0,0,a*x+c*y+e,-(b*x+d*y+f)]};
  });
  const lines:{y:number;parts:PositionedText[]}[]=[];
  for(const item of projected.filter(x=>x.str.trim()).sort((a,b)=>b.transform[5]-a.transform[5])) {
    const y=item.transform[5];
    const current=lines.at(-1);
    if(current&&Math.abs(current.y-y)<=2) current.parts.push(item);
    else lines.push({y,parts:[item]});
  }
  return lines.map(line=>line.parts.sort((a,b)=>a.transform[4]-b.transform[4]).map(item=>item.str.trim()).join(' ')).join('\n');
}

async function makeOcr() {
  const [{createWorker,OEM,PSM}, {default:workerPath}, {default:corePath}, {default:languagePath}]=await Promise.all([
    import('tesseract.js'), import('tesseract.js/dist/worker.min.js?url'),
    import('tesseract.js-core/tesseract-core-lstm.wasm.js?url'),
    import('@tesseract.js-data/spa/4.0.0_best_int/spa.traineddata.gz?url'),
  ]);
  // The trained model is served from NEXOSS itself; document pixels stay in the local worker.
  const langPath=new URL('.',new URL(languagePath,window.location.href)).href;
  const worker=await createWorker('spa',OEM.LSTM_ONLY,{
    workerPath,corePath,langPath,workerBlobURL:false,cacheMethod:'none',legacyCore:false,legacyLang:false,
  });
  try {
    await worker.setParameters({tessedit_pageseg_mode:PSM.SINGLE_BLOCK,preserve_interword_spaces:'1'});
    return worker;
  } catch(e){await worker.terminate();throw e;}
}

async function imageCanvas(file:File) {
  const bitmap=await createImageBitmap(file);
  try{
    const scale=Math.min(1,maxSide/Math.max(bitmap.width,bitmap.height));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(bitmap.width*scale)); canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    const ctx=canvas.getContext('2d',{alpha:false});
    if(!ctx) throw new Error('No se pudo abrir la imagen.');
    ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    return canvas;
  } finally {bitmap.close();}
}

/** Reads the file locally. Only the original PDF is sent by the separate, confirmed submission. */
async function readReceipt<T>(file:File, parse:(text:string)=>T, complete:(result:T)=>boolean) {
  const kind=vatReceiptFileKind(file);
  if(!kind) throw new Error('Elige un PDF, JPG, PNG o WebP de hasta 5 MB.');
  if(kind==='image') {
    const canvas=await imageCanvas(file);
    const worker=await makeOcr();
    try {
      return parse((await worker.recognize(canvas)).data.text);
    } finally {await worker.terminate();canvas.width=0;canvas.height=0;}
  }
  const [pdfjs,{default:workerSrc}]=await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc=workerSrc;
  const task=pdfjs.getDocument({data:new Uint8Array(await file.arrayBuffer()),useWasm:false,
    disableFontFace:true,useWorkerFetch:false,enableXfa:false,stopAtErrors:true,maxImageSize:16_000_000});
  try {
    const pdf=await task.promise;
    if(pdf.numPages>maxPages) throw new Error('La lectura automática admite hasta 3 páginas. Puedes rellenar los campos manualmente.');
    const pages=await Promise.all(Array.from({length:pdf.numPages},(_,i)=>pdf.getPage(i+1)));
    const texts=await Promise.all(pages.map(async page=>layout((await page.getTextContent()).items.filter((x):x is typeof x & PositionedText=>'str' in x&&'transform' in x),page.getViewport({scale:1}).transform)));
    const fromText=parse(texts.join('\n'));
    if(complete(fromText)) return fromText;
    // OCR only for pages with no meaningful text layer; do not combine guesses with partial text.
    if(texts.every(t=>t.replace(/\s/g,'').length<40)) {
      const ocr=await makeOcr();
      try{
        const results=[];
        for(const page of pages) {
          const base=page.getViewport({scale:1});
          const viewport=page.getViewport({scale:Math.min(3,maxSide/Math.max(base.width,base.height))});
          const canvas=document.createElement('canvas');
          canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
          try{
            await page.render({canvas,viewport,background:'#fff'}).promise;
            results.push((await ocr.recognize(canvas)).data.text);
          } finally {canvas.width=0;canvas.height=0;}
        }
        return parse(results.join('\n'));
      }finally{await ocr.terminate();}
    }
    return fromText;
  } finally {await task.destroy();}
}

export function readVatReceipt(file:File) {
  return readReceipt(file,parseVatReceiptDraft,result=>result.multiple||Object.keys(result.draft).length===6);
}
export function readPaymentReceiptText(file:File) {
  return readReceipt(file,text=>text,()=>false);
}
