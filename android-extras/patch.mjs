// Adds qzec's native pieces to the Android project that `npx cap add android` generates:
// the NFC plugin + card-emulation service, the camera/NFC permissions and the service entry.
import { readFileSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import path from 'node:path';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const APP = 'android/app/src/main';
const PKG = 'app/qzec/web';

mkdirSync(path.join(APP, 'java', PKG), { recursive: true });
cpSync(path.join(HERE, 'java', PKG), path.join(APP, 'java', PKG), { recursive: true });
mkdirSync(path.join(APP, 'res', 'xml'), { recursive: true });
cpSync(path.join(HERE, 'res', 'xml', 'qzec_apdu.xml'), path.join(APP, 'res', 'xml', 'qzec_apdu.xml'));

const mf = path.join(APP, 'AndroidManifest.xml');
let xml = readFileSync(mf, 'utf8');
const perms = [
  '<uses-permission android:name="android.permission.CAMERA" />',
  '<uses-permission android:name="android.permission.NFC" />',
  '<uses-feature android:name="android.hardware.camera" android:required="false" />',
  '<uses-feature android:name="android.hardware.nfc" android:required="false" />',
  '<uses-feature android:name="android.hardware.nfc.hce" android:required="false" />',
].filter((p) => !xml.includes(p));
xml = xml.replace(/<application\b/, perms.join('\n    ') + '\n\n    <application');
const service = `
        <service
            android:name=".QzecHceService"
            android:exported="true"
            android:permission="android.permission.BIND_NFC_SERVICE">
            <intent-filter>
                <action android:name="android.nfc.cardemulation.action.HOST_APDU_SERVICE" />
            </intent-filter>
            <meta-data
                android:name="android.nfc.cardemulation.host_apdu_service"
                android:resource="@xml/qzec_apdu" />
        </service>
`;
if (!xml.includes('QzecHceService')) xml = xml.replace(/<\/application>/, service + '    </application>');
writeFileSync(mf, xml);
console.log('android-extras: NFC plugin, HCE service and permissions added');
