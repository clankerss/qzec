package app.qzec.web;

import android.nfc.cardemulation.HostApduService;
import android.os.Bundle;
import java.util.Arrays;

/**
 * Makes this phone act like an NFC card so another phone can read a qzec payment or address.
 *
 * Protocol (ISO 7816-4 style APDUs):
 *   SELECT  00 A4 04 00 06 F0717A656301 00  ->  4-byte big-endian length + 9000   (6A82 if nothing offered)
 *   READ    80 B0 <offset hi> <offset lo> 00 ->  up to 240 bytes from offset + 9000
 */
public class QzecHceService extends HostApduService {
    static final byte[] AID = {(byte) 0xF0, 0x71, 0x7A, 0x65, 0x63, 0x01};
    static final int CHUNK = 240;
    private static final byte[] NOT_FOUND = {(byte) 0x6A, (byte) 0x82};
    private static final byte[] WRONG_P1P2 = {(byte) 0x6B, 0x00};
    private static final byte[] BAD_INS = {(byte) 0x6D, 0x00};

    @Override
    public byte[] processCommandApdu(byte[] apdu, Bundle extras) {
        if (apdu == null || apdu.length < 4) return BAD_INS;
        int cla = apdu[0] & 0xFF, ins = apdu[1] & 0xFF;

        if (cla == 0x00 && ins == 0xA4 && (apdu[2] & 0xFF) == 0x04) {
            int lc = apdu.length > 4 ? apdu[4] & 0xFF : 0;
            if (lc != AID.length || apdu.length < 5 + lc) return NOT_FOUND;
            if (!Arrays.equals(Arrays.copyOfRange(apdu, 5, 5 + lc), AID)) return NOT_FOUND;
            byte[] d = NfcPayload.data;
            if (d == null) return NOT_FOUND;
            int n = d.length;
            return new byte[] {(byte) (n >>> 24), (byte) (n >>> 16), (byte) (n >>> 8), (byte) n, (byte) 0x90, 0x00};
        }

        if (cla == 0x80 && ins == 0xB0) {
            byte[] d = NfcPayload.data;
            if (d == null) return NOT_FOUND;
            int off = ((apdu[2] & 0xFF) << 8) | (apdu[3] & 0xFF);
            if (off > d.length) return WRONG_P1P2;
            int n = Math.min(CHUNK, d.length - off);
            byte[] out = new byte[n + 2];
            System.arraycopy(d, off, out, 0, n);
            out[n] = (byte) 0x90;
            out[n + 1] = 0x00;
            if (off + n >= d.length) {
                Runnable r = NfcPayload.onServed;
                if (r != null) r.run();
            }
            return out;
        }
        return BAD_INS;
    }

    @Override
    public void onDeactivated(int reason) {}
}
