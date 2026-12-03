// Phone-to-phone NFC, available only inside the qzec Android app (native NfcPay plugin).
// On the website and on iPhone every function reports "not available" and the app falls back to QR.
import { Capacitor, registerPlugin } from '@capacitor/core';

const NfcPay = registerPlugin('NfcPay');
let cached = null;

export async function nfcStatus() {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return { ok: false };
  if (cached) return cached;
  try {
    const r = await NfcPay.isAvailable();
    cached = { ok: !!(r.nfc && r.hce), enabled: !!r.enabled };
  } catch {
    cached = { ok: false };
  }
  return cached;
}
export const refreshNfc = () => (cached = null);

const toB64 = (text) => {
  const bytes = new TextEncoder().encode(text);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = (b) => new TextDecoder().decode(Uint8Array.from(atob(b), (c) => c.charCodeAt(0)));

// Let a tapping phone read `text` (an address or a qzec payload). Returns a function that stops offering.
// Only the most recent offer may clear the phone's payload, so a stale screen can't wipe a newer one.
let offerToken = 0;
export async function nfcOffer(text, { onServed } = {}) {
  if (!(await nfcStatus()).ok) return () => {};
  const token = ++offerToken;
  const subs = [];
  if (onServed) subs.push(await NfcPay.addListener('nfcServed', onServed));
  await NfcPay.setPayload({ data: toB64(text) });
  return async () => {
    subs.forEach((s) => s.remove());
    if (token !== offerToken) return;
    try {
      await NfcPay.clear();
    } catch {
      /* ignore */
    }
  };
}

// Read from another phone. Calls onText once per successful read. Returns a stop function.
export async function nfcRead({ onText, onProgress, onError }) {
  const subs = [
    await NfcPay.addListener('nfcRead', (e) => onText(fromB64(e.data))),
    await NfcPay.addListener('nfcProgress', (e) => onProgress?.(e.have, e.total)),
    await NfcPay.addListener('nfcError', (e) => onError?.(e.message)),
  ];
  try {
    await NfcPay.startReading();
  } catch (e) {
    subs.forEach((s) => s.remove());
    throw e;
  }
  return async () => {
    subs.forEach((s) => s.remove());
    try {
      await NfcPay.stopReading();
    } catch {
      /* ignore */
    }
  };
}
