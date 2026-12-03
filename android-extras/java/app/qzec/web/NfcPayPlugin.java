package app.qzec.web;

import android.app.Activity;
import android.content.ComponentName;
import android.content.pm.PackageManager;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.nfc.cardemulation.CardEmulation;
import android.nfc.tech.IsoDep;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;

/**
 * Phone-to-phone NFC for qzec.
 * - setPayload/clear: offer bytes to a tapping phone (this phone acts as a card, see QzecHceService).
 * - startReading/stopReading: read another qzec phone (reader mode). Events: nfcRead, nfcProgress, nfcError, nfcServed.
 */
@CapacitorPlugin(name = "NfcPay")
public class NfcPayPlugin extends Plugin {
    private volatile boolean reading = false;

    private NfcAdapter adapter() {
        return NfcAdapter.getDefaultAdapter(getContext());
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        NfcAdapter a = adapter();
        JSObject r = new JSObject();
        r.put("nfc", a != null);
        r.put("enabled", a != null && a.isEnabled());
        r.put("hce", getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_NFC_HOST_CARD_EMULATION));
        call.resolve(r);
    }

    @PluginMethod
    public void setPayload(PluginCall call) {
        String b64 = call.getString("data");
        if (b64 == null) {
            call.reject("missing data");
            return;
        }
        byte[] d = Base64.decode(b64, Base64.DEFAULT);
        if (d.length > 65535) {
            call.reject("too large for NFC");
            return;
        }
        NfcPayload.data = d;
        NfcPayload.onServed = () -> notifyListeners("nfcServed", new JSObject());
        setPreferred(true);
        call.resolve();
    }

    @PluginMethod
    public void clear(PluginCall call) {
        NfcPayload.data = null;
        NfcPayload.onServed = null;
        setPreferred(false);
        call.resolve();
    }

    private void setPreferred(boolean on) {
        NfcAdapter a = adapter();
        Activity act = getActivity();
        if (a == null || act == null) return;
        act.runOnUiThread(() -> {
            try {
                CardEmulation ce = CardEmulation.getInstance(a);
                if (on) ce.setPreferredService(act, new ComponentName(act, QzecHceService.class));
                else ce.unsetPreferredService(act);
            } catch (Exception ignored) {
                // preferred service is a nice-to-have; the AID still routes to us
            }
        });
    }

    @PluginMethod
    public void startReading(PluginCall call) {
        NfcAdapter a = adapter();
        if (a == null) {
            call.reject("This phone has no NFC");
            return;
        }
        if (!a.isEnabled()) {
            call.reject("Turn on NFC in your phone settings");
            return;
        }
        reading = true;
        enableReader();
        call.resolve();
    }

    @PluginMethod
    public void stopReading(PluginCall call) {
        reading = false;
        disableReader();
        call.resolve();
    }

    private void enableReader() {
        NfcAdapter a = adapter();
        Activity act = getActivity();
        if (a == null || act == null) return;
        int flags = NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B | NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK | NfcAdapter.FLAG_READER_NO_PLATFORM_SOUNDS;
        act.runOnUiThread(() -> {
            try {
                a.enableReaderMode(act, this::onTag, flags, null);
            } catch (Exception e) {
                emitError("Could not start NFC: " + e.getMessage());
            }
        });
    }

    private void disableReader() {
        NfcAdapter a = adapter();
        Activity act = getActivity();
        if (a == null || act == null) return;
        act.runOnUiThread(() -> {
            try {
                a.disableReaderMode(act);
            } catch (Exception ignored) {
                // already off
            }
        });
    }

    private void onTag(Tag tag) {
        IsoDep iso = IsoDep.get(tag);
        if (iso == null) {
            emitError("That is not a phone running qzec");
            return;
        }
        try {
            iso.connect();
            iso.setTimeout(3000);
            byte[] aid = QzecHceService.AID;
            byte[] select = new byte[5 + aid.length + 1];
            select[0] = 0x00;
            select[1] = (byte) 0xA4;
            select[2] = 0x04;
            select[3] = 0x00;
            select[4] = (byte) aid.length;
            System.arraycopy(aid, 0, select, 5, aid.length);
            select[select.length - 1] = 0x00;
            byte[] r = iso.transceive(select);
            if (!ok(r) || r.length != 6) {
                emitError("The other phone is not showing anything to send yet");
                return;
            }
            int len = ((r[0] & 0xFF) << 24) | ((r[1] & 0xFF) << 16) | ((r[2] & 0xFF) << 8) | (r[3] & 0xFF);
            if (len <= 0 || len > 65535) {
                emitError("Unexpected data from the other phone");
                return;
            }
            ByteArrayOutputStream out = new ByteArrayOutputStream(len);
            while (out.size() < len) {
                int off = out.size();
                byte[] read = {(byte) 0x80, (byte) 0xB0, (byte) (off >>> 8), (byte) off, 0x00};
                byte[] resp = iso.transceive(read);
                if (!ok(resp) || resp.length <= 2) {
                    emitError("Transfer interrupted. Keep the phones together and try again.");
                    return;
                }
                out.write(resp, 0, resp.length - 2);
                JSObject p = new JSObject();
                p.put("have", out.size());
                p.put("total", len);
                notifyListeners("nfcProgress", p);
            }
            JSObject res = new JSObject();
            res.put("data", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
            notifyListeners("nfcRead", res);
        } catch (Exception e) {
            emitError("Transfer interrupted. Keep the phones together and try again.");
        } finally {
            try {
                iso.close();
            } catch (Exception ignored) {
                // closed
            }
        }
    }

    private static boolean ok(byte[] r) {
        return r != null && r.length >= 2 && (r[r.length - 2] & 0xFF) == 0x90 && r[r.length - 1] == 0x00;
    }

    private void emitError(String m) {
        JSObject e = new JSObject();
        e.put("message", m);
        notifyListeners("nfcError", e);
    }

    @Override
    protected void handleOnResume() {
        if (reading) enableReader();
    }

    @Override
    protected void handleOnPause() {
        if (reading) disableReader();
    }

    @Override
    protected void handleOnDestroy() {
        NfcPayload.data = null;
        NfcPayload.onServed = null;
    }
}
