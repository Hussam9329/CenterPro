/** Opens the rear camera at a resolution that keeps the QR sharp from a distance and reads
 * every QR it sees until stopped. Uses the phone's own detector when the browser has one. */

interface NativeDetector { detect(source: HTMLVideoElement): Promise<Array<{ rawValue: string }>> }
interface NativeDetectorClass { new (options: { formats: string[] }): NativeDetector; getSupportedFormats(): Promise<string[]> }

async function nativeDetector(): Promise<NativeDetector | null> {
  const Detector = (window as Window & { BarcodeDetector?: NativeDetectorClass }).BarcodeDetector;
  if (!Detector) return null;
  try { return (await Detector.getSupportedFormats()).includes('qr_code') ? new Detector({ formats: ['qr_code'] }) : null; }
  catch { return null; }
}

async function keepFocused(stream: MediaStream) {
  const [track] = stream.getVideoTracks();
  const capabilities = track?.getCapabilities?.() as (MediaTrackCapabilities & { focusMode?: string[] }) | undefined;
  if (!capabilities?.focusMode?.includes('continuous')) return;
  await track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] }).catch(() => { /* A fixed-focus camera still reads the code. */ });
}

const SCAN_EVERY_MS = 120;

function readWithNative(detector: NativeDetector, video: HTMLVideoElement, onText: (text: string) => void): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const next = async () => {
    try { for (const found of await detector.detect(video)) if (!stopped) onText(found.rawValue); }
    catch { /* A frame that is not ready yet; the next one follows. */ }
    if (!stopped) timer = setTimeout(() => { void next(); }, SCAN_EVERY_MS);
  };
  void next();
  return () => { stopped = true; clearTimeout(timer); };
}

async function readWithZxing(video: HTMLVideoElement, onText: (text: string) => void): Promise<() => void> {
  const { BrowserQRCodeReader } = await import('@zxing/browser');
  const reader = new BrowserQRCodeReader(undefined, { delayBetweenScanAttempts: SCAN_EVERY_MS, delayBetweenScanSuccess: SCAN_EVERY_MS });
  const controls = reader.scan(video, result => { if (result) onText(result.getText()); });
  return () => controls.stop();
}

export interface QrCamera { stop: () => void }

export async function openQrCamera(video: HTMLVideoElement, onText: (text: string) => void): Promise<QrCamera> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  });
  // Another start may already own the video element; never take its picture away.
  const release = () => { stream.getTracks().forEach(track => track.stop()); if (video.srcObject === stream) video.srcObject = null; };
  try {
    video.srcObject = stream;
    await video.play();
    await keepFocused(stream);
    const detector = await nativeDetector();
    const stopReading = detector ? readWithNative(detector, video, onText) : await readWithZxing(video, onText);
    return { stop: () => { stopReading(); release(); } };
  } catch (error) { release(); throw error; }
}
