// Browser-only: draw QR codes, play animated QR loops, scan with the camera.
import qrcode from 'qrcode-generator';
import jsQR from 'jsqr';

export function drawQR(canvas, text, { size = 320, quiet = 3, dark = '#0b0b0f', light = '#ffffff' } = {}) {
  const q = qrcode(0, 'L');
  q.addData(text, 'Byte');
  q.make();
  const n = q.getModuleCount();
  const cell = Math.max(2, Math.floor(size / (n + quiet * 2)));
  const px = cell * (n + quiet * 2);
  if (canvas.width !== px) {
    canvas.width = px;
    canvas.height = px;
  }
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, px, px);
  ctx.fillStyle = dark;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) ctx.fillRect((x + quiet) * cell, (y + quiet) * cell, cell, cell);
}

// frames: an array (looped) or a fountain encoder { n, frame(seq) } (endless, never repeats).
export class AnimatedQR {
  constructor(canvas, frames, { fps = 6, size = 320, onFrame } = {}) {
    Object.assign(this, { canvas, frames, fps, size, onFrame, i: 0, timer: null });
  }
  get count() {
    return Array.isArray(this.frames) ? this.frames.length : this.frames.n;
  }
  start() {
    this.stop();
    const tick = () => {
      const arr = Array.isArray(this.frames);
      drawQR(this.canvas, arr ? this.frames[this.i % this.count] : this.frames.frame(this.i), { size: this.size });
      this.onFrame?.(this.i % this.count, this.count, this.i);
      this.i++;
    };
    tick();
    if (this.count > 1) this.timer = setInterval(tick, 1000 / this.fps);
  }
  setFps(fps) {
    this.fps = fps;
    if (this.timer) this.start();
  }
  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }
}

export class Scanner {
  constructor(video, onText) {
    this.video = video;
    this.onText = onText;
    this.stream = null;
    this.running = false;
    this.last = '';
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
  }
  async start() {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera needs HTTPS (or localhost). Use "Paste code" instead.');
    this.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    this.video.srcObject = this.stream;
    this.video.setAttribute('playsinline', '');
    this.video.muted = true;
    await this.video.play();
    this.detector = null;
    try {
      if ('BarcodeDetector' in window && (await window.BarcodeDetector.getSupportedFormats()).includes('qr_code')) {
        this.detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      }
    } catch {
      this.detector = null;
    }
    this.running = true;
    this.loop();
  }
  async loop() {
    while (this.running) {
      try {
        const v = this.video;
        if (v.readyState >= 2 && v.videoWidth) {
          let texts = [];
          if (this.detector) {
            const found = await this.detector.detect(v);
            texts = found.map((f) => f.rawValue);
          } else {
            const scale = Math.min(1, 800 / v.videoWidth);
            const w = Math.round(v.videoWidth * scale);
            const h = Math.round(v.videoHeight * scale);
            this.canvas.width = w;
            this.canvas.height = h;
            this.ctx.drawImage(v, 0, 0, w, h);
            const d = jsQR(this.ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' });
            if (d) texts = [d.data];
          }
          for (const t of texts) {
            if (t && t !== this.last) {
              this.last = t;
              this.onText(t);
            }
          }
        }
      } catch {
        /* keep scanning */
      }
      await new Promise((r) => setTimeout(r, this.detector ? 60 : 90));
    }
  }
  stop() {
    this.running = false;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }
}
