import { DELIVERY_PROOF_MAX_BYTES, DELIVERY_PROOF_PHOTO_INPUT_MAX_BYTES } from '../../domain/orderDeliveryProof.ts';
import { compressImageFile } from '../../utils/imageCompressor.ts';

const photo = /\.(?:jpe?g|png)$/i;
const pdf = /\.pdf$/i;

export function deliveryProofSelectionError(file: Pick<File, 'name' | 'size'>): string {
  if(!file.size || !(photo.test(file.name) || pdf.test(file.name))) return 'Elige una foto JPG o PNG, o un PDF.';
  if(pdf.test(file.name) && file.size > DELIVERY_PROOF_MAX_BYTES) return 'El PDF supera 5 MB. No se modificarán sus páginas ni sus firmas.';
  if(photo.test(file.name) && file.size > DELIVERY_PROOF_PHOTO_INPUT_MAX_BYTES) return 'La foto supera 12 MB. Elige una foto más liviana.';
  return '';
}

export async function prepareDeliveryProof(file:File, optimize = compressImageFile): Promise<File> {
  const error = deliveryProofSelectionError(file);
  if(error) throw new Error(error);
  if(photo.test(file.name) && file.size > 512 * 1024) {
    try {
      // Preserve proportions and avoid the generic utility's aggressive
      // quality/scale retries: fine text, ink signatures and seals are evidence.
      const result = await optimize(file, { maxDimension:2560, quality:0.94, maxSizeBytes:Infinity, mimeType:'image/jpeg' });
      if(result.width > 0 && result.height > 0 && result.dataUrl.startsWith('data:image/jpeg;base64,') &&
          result.compressedSize < file.size && result.compressedSize <= DELIVERY_PROOF_MAX_BYTES) {
        const raw = atob(result.dataUrl.slice('data:image/jpeg;base64,'.length));
        const jpeg = Uint8Array.from(raw, char => char.charCodeAt(0));
        if(jpeg.length === result.compressedSize && jpeg.length >= 4 &&
           jpeg[0] === 255 && jpeg[1] === 216 && jpeg[jpeg.length-2] === 255 && jpeg[jpeg.length-1] === 217) {
          return new File([jpeg], file.name.replace(/\.[^.]+$/,'.jpg'), {type:'image/jpeg',lastModified:file.lastModified});
        }
      }
    } catch {
      // When the optimizer is unavailable, prefer the intact source if it fits.
    }
  }
  if(file.size > DELIVERY_PROOF_MAX_BYTES) throw new Error('La foto no se pudo reducir a 5 MB sin bajar demasiado la calidad. Elige una foto más liviana.');
  return file;
}
