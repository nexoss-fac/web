type Frame = HTMLVideoElement | HTMLImageElement;
type Detector = { detect: (frame: HTMLCanvasElement) => Promise<Array<{ rawValue: string }>> };
type DetectorClass = {
  new(options: { formats: string[] }): Detector;
  getSupportedFormats(): Promise<string[]>;
};

const formats = ['ean_8', 'ean_13', 'upc_a', 'code_128', 'itf'];

export async function createCameraBarcodeDecoder() {
  const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
    import('@zxing/browser'), import('@zxing/library'),
  ]);
  const reader = new BrowserMultiFormatReader(new Map<number, unknown>([
    [DecodeHintType.POSSIBLE_FORMATS, [
      BarcodeFormat.EAN_8, BarcodeFormat.EAN_13, BarcodeFormat.UPC_A, BarcodeFormat.CODE_128, BarcodeFormat.ITF,
    ]],
    [DecodeHintType.TRY_HARDER, true],
  ]));
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  let native: Detector | undefined;
  const NativeDetector = (globalThis as typeof globalThis & { BarcodeDetector?: DetectorClass }).BarcodeDetector;
  if (NativeDetector) {
    try {
      const supported = await NativeDetector.getSupportedFormats();
      const selected = formats.filter(format => supported.includes(format));
      if (selected.length) native = new NativeDetector({ formats: selected });
    } catch { /* The local decoder works without a system detector. */ }
  }

  return async (frame: Frame, centerOnly: boolean): Promise<string | undefined> => {
    const width = 'videoWidth' in frame ? frame.videoWidth : frame.naturalWidth;
    const height = 'videoHeight' in frame ? frame.videoHeight : frame.naturalHeight;
    if (!context || !width || !height) return;
    // Sample a band around the guide at higher detail on alternating passes.
    // Keeping the full width preserves the blank spaces before and after the bars.
    const sourceHeight = centerOnly ? Math.max(1, Math.round(height * 0.32)) : height;
    const offsetY = Math.floor((height - sourceHeight) / 2);
    const scale = Math.min(centerOnly ? 2 : 1, (centerOnly ? 1720 : 1240) / Math.max(width, sourceHeight));
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(sourceHeight * scale));
    if (canvas.width !== targetWidth) canvas.width = targetWidth;
    if (canvas.height !== targetHeight) canvas.height = targetHeight;
    context.drawImage(frame, 0, offsetY, width, sourceHeight, 0, 0, targetWidth, targetHeight);

    if (native) {
      try {
        const codes = [...new Set((await native.detect(canvas)).map(match => match.rawValue).filter(Boolean))];
        if (codes.length === 1) return codes[0];
        if (codes.length > 1) return;
      } catch { native = undefined; }
    }
    try { return reader.decodeFromCanvas(canvas).getText(); }
    catch { return; }
  };
}
