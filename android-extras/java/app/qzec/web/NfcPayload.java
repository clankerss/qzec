package app.qzec.web;

/** What this phone hands out when another phone taps it (set by NfcPayPlugin, served by QzecHceService). */
final class NfcPayload {
    static volatile byte[] data = null;
    static volatile Runnable onServed = null;

    private NfcPayload() {}
}
