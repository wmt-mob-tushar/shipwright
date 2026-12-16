// Copied from mobpilot @ 342bef1: packages/build-audit/src/catalog.ts
// Do not edit here except imports; update by copying again from MobPilot.
import type { AuditPermission, AuditSeverity, SdkCategory } from './types';
import type { PolicyKey } from './policies';

export interface PermissionRule {
  label: string;
  protection: AuditPermission['protection'];
  purpose: string;
  /** Code markers (DEX type prefixes / strings) that show the permission is actually used. */
  uses?: string[];
  /** Google Play restricts this permission (declaration form / core-functionality rule). */
  restricted?: PolicyKey;
  /** Deprecated or ignored from this targetSdk upwards. */
  ignoredFrom?: number;
  /** iOS Info.plist purpose string needed for the same capability. */
  ios?: string;
  note?: string;
}

const LOCATION = ['Landroid/location/LocationManager', 'Lcom/google/android/gms/location/', 'Landroid/location/Location;', 'Landroid/bluetooth/le/', 'Landroid/net/wifi/WifiManager', 'Lcom/baseflow/geolocator', 'Lcom/lyokone/location', 'Lcom/mapbox/', 'Lcom/google/android/gms/maps/'];
const STORAGE = ['Landroid/os/Environment', 'Landroid/provider/MediaStore', 'getExternalStorage'];
const MEDIA = ['Landroid/provider/MediaStore', 'Landroid/media/MediaMetadataRetriever', 'Lio/flutter/plugins/imagepicker', 'Lcom/reactnative/ivpusic/imagepicker'];

export const PERMISSIONS: Record<string, PermissionRule> = {
  'android.permission.INTERNET': { label: 'Internet', protection: 'normal', purpose: 'Open network connections.' },
  'android.permission.ACCESS_NETWORK_STATE': { label: 'Network state', protection: 'normal', purpose: 'Check connectivity.' },
  'android.permission.ACCESS_WIFI_STATE': { label: 'Wi-Fi state', protection: 'normal', purpose: 'Read Wi-Fi status.' },
  'android.permission.CAMERA': { label: 'Camera', protection: 'dangerous', purpose: 'Take photos/videos, scan codes.', ios: 'NSCameraUsageDescription',
    uses: ['Landroid/hardware/Camera', 'Landroid/hardware/camera2/', 'Landroidx/camera/', 'Lcom/google/mlkit/vision', 'Lio/flutter/plugins/camera', 'Lcom/journeyapps/barcodescanner', 'Lcom/google/zxing/client/android', 'Lcom/mrousavy/camera', 'Lorg/webrtc/Camera'] },
  'android.permission.RECORD_AUDIO': { label: 'Microphone', protection: 'dangerous', purpose: 'Record audio, voice input, calls.', ios: 'NSMicrophoneUsageDescription',
    uses: ['Landroid/media/AudioRecord', 'Landroid/media/MediaRecorder', 'Landroid/speech/SpeechRecognizer', 'Lorg/webrtc/audio', 'Lio/agora/'] },
  'android.permission.ACCESS_FINE_LOCATION': { label: 'Precise location', protection: 'dangerous', purpose: 'GPS-level location.', ios: 'NSLocationWhenInUseUsageDescription', uses: LOCATION },
  'android.permission.ACCESS_COARSE_LOCATION': { label: 'Approximate location', protection: 'dangerous', purpose: 'Network-level location.', ios: 'NSLocationWhenInUseUsageDescription', uses: LOCATION },
  'android.permission.ACCESS_BACKGROUND_LOCATION': { label: 'Background location', protection: 'dangerous', purpose: 'Location while the app is not in use.', restricted: 'backgroundLocation',
    ios: 'NSLocationAlwaysAndWhenInUseUsageDescription', uses: ['Lcom/google/android/gms/location/Geofenc', 'Landroid/location/LocationManager', 'Lcom/google/android/gms/location/FusedLocationProviderClient', 'Lcom/transistorsoft/'] },
  'android.permission.ACCESS_MEDIA_LOCATION': { label: 'Photo location (EXIF)', protection: 'dangerous', purpose: 'Read GPS data inside photos.', uses: ['Landroid/media/ExifInterface', 'Landroidx/exifinterface/', 'setRequireOriginal'] },
  'android.permission.READ_CONTACTS': { label: 'Read contacts', protection: 'dangerous', purpose: 'Read the address book.', ios: 'NSContactsUsageDescription', uses: ['Landroid/provider/ContactsContract'] },
  'android.permission.WRITE_CONTACTS': { label: 'Write contacts', protection: 'dangerous', purpose: 'Modify the address book.', ios: 'NSContactsUsageDescription', uses: ['Landroid/provider/ContactsContract'] },
  'android.permission.GET_ACCOUNTS': { label: 'Device accounts', protection: 'dangerous', purpose: 'List accounts on the device.', uses: ['Landroid/accounts/AccountManager'] },
  'android.permission.READ_CALENDAR': { label: 'Read calendar', protection: 'dangerous', purpose: 'Read calendar events.', ios: 'NSCalendarsFullAccessUsageDescription', uses: ['Landroid/provider/CalendarContract'] },
  'android.permission.WRITE_CALENDAR': { label: 'Write calendar', protection: 'dangerous', purpose: 'Add/modify calendar events.', ios: 'NSCalendarsWriteOnlyAccessUsageDescription', uses: ['Landroid/provider/CalendarContract'] },
  'android.permission.READ_SMS': { label: 'Read SMS', protection: 'dangerous', purpose: 'Read text messages.', restricted: 'smsCallLog', uses: ['Landroid/provider/Telephony', 'content://sms'],
    note: 'For OTP auto-fill use the SMS Retriever / SMS User Consent API — it needs no SMS permission.' },
  'android.permission.RECEIVE_SMS': { label: 'Receive SMS', protection: 'dangerous', purpose: 'Intercept incoming texts.', restricted: 'smsCallLog', uses: ['android.provider.Telephony.SMS_RECEIVED', 'Landroid/telephony/SmsMessage'],
    note: 'For OTP auto-fill use the SMS Retriever / SMS User Consent API — it needs no SMS permission.' },
  'android.permission.SEND_SMS': { label: 'Send SMS', protection: 'dangerous', purpose: 'Send texts directly.', restricted: 'smsCallLog', uses: ['Landroid/telephony/SmsManager'] },
  'android.permission.RECEIVE_MMS': { label: 'Receive MMS', protection: 'dangerous', purpose: 'Intercept MMS.', restricted: 'smsCallLog' },
  'android.permission.RECEIVE_WAP_PUSH': { label: 'Receive WAP push', protection: 'dangerous', purpose: 'WAP push messages.', restricted: 'smsCallLog' },
  'android.permission.READ_CALL_LOG': { label: 'Read call log', protection: 'dangerous', purpose: 'Read call history.', restricted: 'smsCallLog', uses: ['Landroid/provider/CallLog'] },
  'android.permission.WRITE_CALL_LOG': { label: 'Write call log', protection: 'dangerous', purpose: 'Modify call history.', restricted: 'smsCallLog', uses: ['Landroid/provider/CallLog'] },
  'android.permission.PROCESS_OUTGOING_CALLS': { label: 'Outgoing calls', protection: 'dangerous', purpose: 'See/redirect outgoing calls.', restricted: 'smsCallLog', ignoredFrom: 29 },
  'android.permission.CALL_PHONE': { label: 'Place calls', protection: 'dangerous', purpose: 'Call without the dialer.', uses: ['android.intent.action.CALL', 'Landroid/telecom/TelecomManager'],
    note: 'Opening the dialer with ACTION_DIAL needs no permission.' },
  'android.permission.ANSWER_PHONE_CALLS': { label: 'Answer calls', protection: 'dangerous', purpose: 'Answer incoming calls.', uses: ['Landroid/telecom/TelecomManager'] },
  'android.permission.READ_PHONE_STATE': { label: 'Phone state', protection: 'dangerous', purpose: 'Network/call state, device identifiers.', uses: ['Landroid/telephony/TelephonyManager', 'Landroid/telephony/SubscriptionManager'],
    note: 'Often pulled in by old SDKs; device identifiers (IMEI) are not available to normal apps anymore.' },
  'android.permission.READ_PHONE_NUMBERS': { label: 'Phone numbers', protection: 'dangerous', purpose: 'Read the SIM phone number.', uses: ['getLine1Number', 'Landroid/telephony/SubscriptionManager'],
    note: 'For login use the Phone Number Hint API — it needs no permission.' },
  'android.permission.BODY_SENSORS': { label: 'Body sensors', protection: 'dangerous', purpose: 'Heart-rate and similar sensors.', ios: 'NSHealthShareUsageDescription', uses: ['Landroid/hardware/SensorManager'] },
  'android.permission.BODY_SENSORS_BACKGROUND': { label: 'Body sensors (background)', protection: 'dangerous', purpose: 'Body sensors while in background.', uses: ['Landroid/hardware/SensorManager'] },
  'android.permission.ACTIVITY_RECOGNITION': { label: 'Physical activity', protection: 'dangerous', purpose: 'Step counting, activity detection.', ios: 'NSMotionUsageDescription', uses: ['Lcom/google/android/gms/location/ActivityRecognition', 'Landroid/hardware/SensorManager', 'Lcom/google/android/gms/fitness'] },
  'android.permission.BLUETOOTH_SCAN': { label: 'Bluetooth scan', protection: 'dangerous', purpose: 'Discover nearby Bluetooth devices.', ios: 'NSBluetoothAlwaysUsageDescription', uses: ['Landroid/bluetooth/'] },
  'android.permission.BLUETOOTH_CONNECT': { label: 'Bluetooth connect', protection: 'dangerous', purpose: 'Connect to paired devices.', ios: 'NSBluetoothAlwaysUsageDescription', uses: ['Landroid/bluetooth/'] },
  'android.permission.BLUETOOTH_ADVERTISE': { label: 'Bluetooth advertise', protection: 'dangerous', purpose: 'Be discoverable over BLE.', uses: ['Landroid/bluetooth/le/BluetoothLeAdvertiser'] },
  'android.permission.BLUETOOTH': { label: 'Bluetooth (legacy)', protection: 'normal', purpose: 'Bluetooth on Android ≤ 11.', uses: ['Landroid/bluetooth/'] },
  'android.permission.BLUETOOTH_ADMIN': { label: 'Bluetooth admin (legacy)', protection: 'normal', purpose: 'Bluetooth discovery on Android ≤ 11.', uses: ['Landroid/bluetooth/'] },
  'android.permission.NEARBY_WIFI_DEVICES': { label: 'Nearby Wi-Fi devices', protection: 'dangerous', purpose: 'Wi-Fi Direct / Aware.', uses: ['Landroid/net/wifi/p2p/', 'Landroid/net/wifi/aware/', 'Landroid/net/wifi/WifiManager'] },
  'android.permission.UWB_RANGING': { label: 'Ultra-wideband', protection: 'dangerous', purpose: 'UWB ranging.', uses: ['Landroidx/core/uwb', 'Landroid/uwb/'] },
  'android.permission.POST_NOTIFICATIONS': { label: 'Notifications', protection: 'dangerous', purpose: 'Show notifications (Android 13+).', uses: ['Landroid/app/NotificationManager', 'Landroidx/core/app/NotificationCompat', 'Landroidx/core/app/NotificationManagerCompat'] },
  'android.permission.READ_MEDIA_IMAGES': { label: 'Photos', protection: 'dangerous', purpose: 'Read all images on the device.', restricted: 'photoVideo', ios: 'NSPhotoLibraryUsageDescription', uses: MEDIA,
    note: 'One-off picking should use the Android Photo Picker, which needs no permission.' },
  'android.permission.READ_MEDIA_VIDEO': { label: 'Videos', protection: 'dangerous', purpose: 'Read all videos on the device.', restricted: 'photoVideo', ios: 'NSPhotoLibraryUsageDescription', uses: MEDIA,
    note: 'One-off picking should use the Android Photo Picker, which needs no permission.' },
  'android.permission.READ_MEDIA_VISUAL_USER_SELECTED': { label: 'Selected photos', protection: 'dangerous', purpose: 'Partial photo access (Android 14+).', uses: MEDIA },
  'android.permission.READ_MEDIA_AUDIO': { label: 'Audio files', protection: 'dangerous', purpose: 'Read music/audio files.', ios: 'NSAppleMusicUsageDescription', uses: ['Landroid/provider/MediaStore'] },
  'android.permission.READ_EXTERNAL_STORAGE': { label: 'Read storage (legacy)', protection: 'dangerous', purpose: 'Shared storage on Android ≤ 12.', ignoredFrom: 33, uses: STORAGE },
  'android.permission.WRITE_EXTERNAL_STORAGE': { label: 'Write storage (legacy)', protection: 'dangerous', purpose: 'Shared storage on Android ≤ 10.', ignoredFrom: 30, uses: STORAGE },
  'android.permission.MANAGE_EXTERNAL_STORAGE': { label: 'All files access', protection: 'special', purpose: 'Read/write every file on shared storage.', restricted: 'allFiles' },
  'android.permission.QUERY_ALL_PACKAGES': { label: 'See all installed apps', protection: 'normal', purpose: 'Enumerate every installed app.', restricted: 'queryAllPackages',
    note: 'Usually replaceable by a <queries> element listing the specific packages/intents needed.' },
  'android.permission.REQUEST_INSTALL_PACKAGES': { label: 'Install other apps', protection: 'signature', purpose: 'Install APKs.', restricted: 'installPackages', uses: ['application/vnd.android.package-archive', 'Landroid/content/pm/PackageInstaller'] },
  'android.permission.REQUEST_DELETE_PACKAGES': { label: 'Uninstall other apps', protection: 'normal', purpose: 'Request uninstalling apps.', uses: ['android.intent.action.DELETE', 'Landroid/content/pm/PackageInstaller'] },
  'android.permission.SYSTEM_ALERT_WINDOW': { label: 'Draw over other apps', protection: 'special', purpose: 'Overlay windows.', uses: ['android.settings.action.MANAGE_OVERLAY_PERMISSION', 'canDrawOverlays'] },
  'android.permission.SCHEDULE_EXACT_ALARM': { label: 'Exact alarms', protection: 'special', purpose: 'Schedule alarms at an exact time.', restricted: 'exactAlarm', uses: ['setExact', 'setExactAndAllowWhileIdle', 'setAlarmClock'] },
  'android.permission.USE_EXACT_ALARM': { label: 'Exact alarms (auto-granted)', protection: 'normal', purpose: 'Alarm clock / calendar apps only.', restricted: 'exactAlarm', uses: ['setExact', 'setExactAndAllowWhileIdle', 'setAlarmClock'] },
  'android.permission.USE_FULL_SCREEN_INTENT': { label: 'Full-screen notifications', protection: 'special', purpose: 'Calls and alarms that take over the screen.', restricted: 'fullScreenIntent', uses: ['setFullScreenIntent'] },
  'android.permission.FOREGROUND_SERVICE': { label: 'Foreground service', protection: 'normal', purpose: 'Long-running visible work.', uses: ['startForeground', 'startForegroundService'] },
  'android.permission.RECEIVE_BOOT_COMPLETED': { label: 'Run at startup', protection: 'normal', purpose: 'Start after the device boots.', uses: ['android.intent.action.BOOT_COMPLETED'] },
  'android.permission.WAKE_LOCK': { label: 'Keep awake', protection: 'normal', purpose: 'Prevent the device from sleeping.', uses: ['Landroid/os/PowerManager', 'Landroidx/work/'] },
  'android.permission.VIBRATE': { label: 'Vibrate', protection: 'normal', purpose: 'Haptics.', uses: ['Landroid/os/Vibrator', 'Landroid/os/VibratorManager', 'performHapticFeedback', 'Landroidx/core/app/NotificationCompat'] },
  'android.permission.USE_BIOMETRIC': { label: 'Biometrics', protection: 'normal', purpose: 'Fingerprint/face unlock.', ios: 'NSFaceIDUsageDescription', uses: ['Landroidx/biometric/', 'Landroid/hardware/biometrics/'] },
  'android.permission.USE_FINGERPRINT': { label: 'Fingerprint (legacy)', protection: 'normal', purpose: 'Legacy fingerprint API.', ignoredFrom: 28, uses: ['Landroid/hardware/fingerprint/', 'Landroidx/biometric/'] },
  'android.permission.NFC': { label: 'NFC', protection: 'normal', purpose: 'Near-field communication.', ios: 'NFCReaderUsageDescription', uses: ['Landroid/nfc/'] },
  'android.permission.WRITE_SETTINGS': { label: 'Modify system settings', protection: 'special', purpose: 'Change system settings.', uses: ['Landroid/provider/Settings$System', 'android.settings.action.MANAGE_WRITE_SETTINGS'] },
  'android.permission.PACKAGE_USAGE_STATS': { label: 'Usage access', protection: 'special', purpose: 'Read app usage history.', uses: ['Landroid/app/usage/UsageStatsManager'] },
  'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS': { label: 'Ignore battery optimisation', protection: 'normal', purpose: 'Ask to be exempt from Doze.', uses: ['android.settings.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS'],
    note: 'Google Play only allows this for apps whose core function breaks under Doze.' },
  'android.permission.READ_PRIVILEGED_PHONE_STATE': { label: 'Privileged phone state', protection: 'system', purpose: 'System apps only.' },
  'android.permission.CHANGE_WIFI_STATE': { label: 'Change Wi-Fi', protection: 'normal', purpose: 'Toggle/connect Wi-Fi.', uses: ['Landroid/net/wifi/WifiManager', 'Landroid/net/wifi/WifiNetworkSpecifier'] },
  'android.permission.CHANGE_NETWORK_STATE': { label: 'Change network', protection: 'normal', purpose: 'Change connectivity.', uses: ['Landroid/net/ConnectivityManager'] },
  'android.permission.MODIFY_AUDIO_SETTINGS': { label: 'Audio settings', protection: 'normal', purpose: 'Change volume/routing.', uses: ['Landroid/media/AudioManager'] },
  'android.permission.FLASHLIGHT': { label: 'Flashlight', protection: 'normal', purpose: 'Torch.', uses: ['setTorchMode', 'Landroid/hardware/Camera'] },
  'com.google.android.gms.permission.AD_ID': { label: 'Advertising ID', protection: 'normal', purpose: 'Read the advertising ID (ads, attribution).', restricted: 'adId', ios: 'NSUserTrackingUsageDescription (App Tracking Transparency)',
    uses: ['Lcom/google/android/gms/ads/identifier/AdvertisingIdClient', 'Lcom/google/android/gms/ads/', 'Lcom/appsflyer', 'Lcom/adjust/sdk', 'Lcom/facebook/appevents', 'Lcom/google/firebase/analytics', 'Lcom/google/android/gms/measurement'] },
  'com.google.android.c2dm.permission.RECEIVE': { label: 'Push messages (FCM)', protection: 'normal', purpose: 'Receive Firebase Cloud Messaging.', uses: ['Lcom/google/firebase/messaging', 'Lcom/google/android/gms/gcm'] },
  'com.android.vending.BILLING': { label: 'Google Play Billing', protection: 'normal', purpose: 'In-app purchases.', uses: ['Lcom/android/billingclient/', 'Lcom/android/vending/billing'] },
  'android.permission.health.': { label: 'Health Connect', protection: 'dangerous', purpose: 'Read/write Health Connect records.', restricted: 'healthConnect', ios: 'NSHealthShareUsageDescription' },
};

/** Lookup with prefix support (android.permission.health.READ_STEPS → health entry). */
export function permissionRule(name: string): PermissionRule | undefined {
  if (PERMISSIONS[name]) return PERMISSIONS[name];
  if (name.startsWith('android.permission.health.')) return PERMISSIONS['android.permission.health.'];
  if (name.startsWith('android.permission.FOREGROUND_SERVICE_')) {
    return { label: `Foreground service: ${name.slice(38).toLowerCase().replace(/_/g, ' ')}`, protection: 'normal', purpose: 'Typed foreground service (Android 14+).', restricted: 'foregroundService', uses: ['startForeground'] };
  }
  return undefined;
}

export interface SdkRule {
  id: string;
  name: string;
  category: SdkCategory;
  /** DEX type prefixes. */
  match: string[];
  /** Data the SDK typically collects — goes into the Data safety / App Privacy answers. */
  collects?: string;
  /** Vendor hosts, so its endpoints are not mistaken for the app's backend. */
  hosts?: string[];
  note?: string;
}

export const SDKS: SdkRule[] = [
  // Frameworks
  { id: 'flutter', name: 'Flutter', category: 'framework', match: ['Lio/flutter/embedding/'] },
  { id: 'react-native', name: 'React Native', category: 'framework', match: ['Lcom/facebook/react/ReactActivity', 'Lcom/facebook/react/bridge/'] },
  { id: 'expo', name: 'Expo', category: 'framework', match: ['Lexpo/modules/'] },
  { id: 'unity', name: 'Unity', category: 'framework', match: ['Lcom/unity3d/player/'] },
  { id: 'xamarin', name: 'Xamarin / .NET MAUI', category: 'framework', match: ['Lmono/android/', 'Lcrc64'] },
  { id: 'cordova', name: 'Apache Cordova', category: 'framework', match: ['Lorg/apache/cordova/'] },
  { id: 'capacitor', name: 'Capacitor (Ionic)', category: 'framework', match: ['Lcom/getcapacitor/'] },
  { id: 'compose', name: 'Jetpack Compose', category: 'framework', match: ['Landroidx/compose/ui/'] },
  // OTA code updates
  { id: 'codepush', name: 'CodePush (OTA JS updates)', category: 'ota-updates', match: ['Lcom/microsoft/codepush/'], note: 'Downloads new JavaScript at runtime.' },
  { id: 'expo-updates', name: 'Expo Updates (OTA JS updates)', category: 'ota-updates', match: ['Lexpo/modules/updates/'], note: 'Downloads new JavaScript at runtime.' },
  { id: 'shorebird', name: 'Shorebird (OTA Dart patches)', category: 'ota-updates', match: ['Ldev/shorebird/'], note: 'Patches Dart code at runtime.' },
  // Firebase / Google
  { id: 'firebase-analytics', name: 'Google Analytics for Firebase', category: 'analytics', match: ['Lcom/google/firebase/analytics/', 'Lcom/google/android/gms/measurement/'], collects: 'App interactions, device IDs (App instance ID, Advertising ID)', hosts: ['app-measurement.com', 'firebase-settings.crashlytics.com'] },
  { id: 'crashlytics', name: 'Firebase Crashlytics', category: 'crash', match: ['Lcom/google/firebase/crashlytics/'], collects: 'Crash logs, diagnostics, device IDs', hosts: ['crashlytics.com', 'firebase-settings.crashlytics.com'] },
  { id: 'fcm', name: 'Firebase Cloud Messaging', category: 'push', match: ['Lcom/google/firebase/messaging/'], collects: 'Device/push token', hosts: ['fcm.googleapis.com'] },
  { id: 'firebase-auth', name: 'Firebase Authentication', category: 'auth', match: ['Lcom/google/firebase/auth/'], collects: 'Email, phone number, user IDs', hosts: ['identitytoolkit.googleapis.com', 'securetoken.googleapis.com'] },
  { id: 'firestore', name: 'Cloud Firestore', category: 'database', match: ['Lcom/google/firebase/firestore/'], hosts: ['firestore.googleapis.com'] },
  { id: 'rtdb', name: 'Firebase Realtime Database', category: 'database', match: ['Lcom/google/firebase/database/'], hosts: ['firebaseio.com', 'firebasedatabase.app'] },
  { id: 'firebase-storage', name: 'Firebase Storage', category: 'database', match: ['Lcom/google/firebase/storage/'], hosts: ['firebasestorage.googleapis.com', 'firebasestorage.app'] },
  { id: 'remote-config', name: 'Firebase Remote Config', category: 'other', match: ['Lcom/google/firebase/remoteconfig/'], hosts: ['firebaseremoteconfig.googleapis.com'] },
  { id: 'firebase-perf', name: 'Firebase Performance', category: 'crash', match: ['Lcom/google/firebase/perf/'], collects: 'Performance diagnostics' },
  { id: 'dynamic-links', name: 'Firebase Dynamic Links (shut down)', category: 'other', match: ['Lcom/google/firebase/dynamiclinks/'], note: 'Service shut down on 25 Aug 2025 — links no longer resolve.' },
  { id: 'admob', name: 'Google Mobile Ads (AdMob)', category: 'ads', match: ['Lcom/google/android/gms/ads/MobileAds', 'Lcom/google/android/gms/ads/AdView', 'Lcom/google/android/gms/ads/AdRequest'], collects: 'Advertising ID, approximate location, app interactions', hosts: ['googleads.g.doubleclick.net', 'pagead2.googlesyndication.com', 'googlesyndication.com'] },
  { id: 'google-maps', name: 'Google Maps SDK', category: 'maps', match: ['Lcom/google/android/gms/maps/'], hosts: ['maps.googleapis.com'] },
  { id: 'places', name: 'Google Places SDK', category: 'maps', match: ['Lcom/google/android/libraries/places/'], hosts: ['places.googleapis.com'] },
  { id: 'google-signin', name: 'Google Sign-In (legacy)', category: 'auth', match: ['Lcom/google/android/gms/auth/api/signin/'], collects: 'Name, email, Google account ID', note: 'Deprecated — Google recommends Credential Manager.' },
  { id: 'credential-manager', name: 'Credential Manager', category: 'auth', match: ['Landroidx/credentials/'] },
  { id: 'play-billing', name: 'Google Play Billing', category: 'payments', match: ['Lcom/android/billingclient/'], collects: 'Purchase history' },
  { id: 'play-integrity', name: 'Play Integrity API', category: 'security', match: ['Lcom/google/android/play/core/integrity/'] },
  { id: 'safetynet', name: 'SafetyNet Attestation (shut down)', category: 'security', match: ['Lcom/google/android/gms/safetynet/'], note: 'Turned off by Google — use Play Integrity.' },
  { id: 'mlkit', name: 'ML Kit', category: 'ml', match: ['Lcom/google/mlkit/'] },
  { id: 'google-pay', name: 'Google Pay', category: 'payments', match: ['Lcom/google/android/gms/wallet/'], collects: 'Payment info' },
  // Meta
  { id: 'facebook-core', name: 'Meta (Facebook) SDK — App Events', category: 'analytics', match: ['Lcom/facebook/appevents/', 'Lcom/facebook/FacebookSdk'], collects: 'App interactions, Advertising ID, device info', hosts: ['graph.facebook.com', 'facebook.com'] },
  { id: 'facebook-login', name: 'Facebook Login', category: 'auth', match: ['Lcom/facebook/login/'], collects: 'Name, email, Facebook user ID' },
  { id: 'facebook-ads', name: 'Meta Audience Network', category: 'ads', match: ['Lcom/facebook/ads/'], collects: 'Advertising ID, app interactions' },
  // Attribution
  { id: 'appsflyer', name: 'AppsFlyer', category: 'attribution', match: ['Lcom/appsflyer/'], collects: 'Advertising ID, install attribution, device info', hosts: ['appsflyer.com', 'appsflyersdk.com'] },
  { id: 'adjust', name: 'Adjust', category: 'attribution', match: ['Lcom/adjust/sdk/'], collects: 'Advertising ID, install attribution', hosts: ['adjust.com'] },
  { id: 'branch', name: 'Branch', category: 'attribution', match: ['Lio/branch/'], collects: 'Advertising ID, deep-link attribution', hosts: ['branch.io', 'app.link'] },
  { id: 'singular', name: 'Singular', category: 'attribution', match: ['Lcom/singular/sdk/'], collects: 'Advertising ID, attribution' },
  { id: 'kochava', name: 'Kochava', category: 'attribution', match: ['Lcom/kochava/'], collects: 'Advertising ID, attribution' },
  // Analytics / engagement
  { id: 'mixpanel', name: 'Mixpanel', category: 'analytics', match: ['Lcom/mixpanel/'], collects: 'App interactions, device IDs', hosts: ['mixpanel.com'] },
  { id: 'amplitude', name: 'Amplitude', category: 'analytics', match: ['Lcom/amplitude/'], collects: 'App interactions, device IDs', hosts: ['amplitude.com'] },
  { id: 'segment', name: 'Segment', category: 'analytics', match: ['Lcom/segment/analytics/'], collects: 'App interactions, user IDs', hosts: ['segment.io', 'segment.com'] },
  { id: 'clevertap', name: 'CleverTap', category: 'analytics', match: ['Lcom/clevertap/'], collects: 'App interactions, push token, user profile', hosts: ['clevertap-prod.com', 'wzrkt.com'] },
  { id: 'moengage', name: 'MoEngage', category: 'analytics', match: ['Lcom/moengage/'], collects: 'App interactions, push token, user profile', hosts: ['moengage.com'] },
  { id: 'webengage', name: 'WebEngage', category: 'analytics', match: ['Lcom/webengage/'], collects: 'App interactions, user profile', hosts: ['webengage.com'] },
  { id: 'braze', name: 'Braze', category: 'push', match: ['Lcom/braze/', 'Lcom/appboy/'], collects: 'App interactions, push token, user profile', hosts: ['braze.com', 'appboy.com'] },
  { id: 'onesignal', name: 'OneSignal', category: 'push', match: ['Lcom/onesignal/'], collects: 'Push token, device info', hosts: ['onesignal.com'] },
  { id: 'posthog', name: 'PostHog', category: 'analytics', match: ['Lcom/posthog/'], collects: 'App interactions', hosts: ['posthog.com'] },
  // Session replay
  { id: 'clarity', name: 'Microsoft Clarity', category: 'session-replay', match: ['Lcom/microsoft/clarity/'], collects: 'Screen recordings of user sessions, interactions', hosts: ['clarity.ms'] },
  { id: 'uxcam', name: 'UXCam', category: 'session-replay', match: ['Lcom/uxcam/'], collects: 'Screen recordings of user sessions', hosts: ['uxcam.com'] },
  { id: 'smartlook', name: 'Smartlook', category: 'session-replay', match: ['Lcom/smartlook/'], collects: 'Screen recordings of user sessions', hosts: ['smartlook.com'] },
  { id: 'fullstory', name: 'FullStory', category: 'session-replay', match: ['Lcom/fullstory/'], collects: 'Screen recordings of user sessions', hosts: ['fullstory.com'] },
  // Crash / monitoring
  { id: 'sentry', name: 'Sentry', category: 'crash', match: ['Lio/sentry/'], collects: 'Crash logs, diagnostics', hosts: ['sentry.io', 'ingest.sentry.io'] },
  { id: 'bugsnag', name: 'Bugsnag', category: 'crash', match: ['Lcom/bugsnag/'], collects: 'Crash logs, diagnostics', hosts: ['bugsnag.com'] },
  { id: 'newrelic', name: 'New Relic', category: 'crash', match: ['Lcom/newrelic/'], collects: 'Diagnostics, network performance', hosts: ['newrelic.com', 'nr-data.net'] },
  { id: 'datadog', name: 'Datadog RUM', category: 'crash', match: ['Lcom/datadog/'], collects: 'Diagnostics, interactions', hosts: ['datadoghq.com'] },
  { id: 'instabug', name: 'Instabug', category: 'crash', match: ['Lcom/instabug/'], collects: 'Crash logs, screenshots, diagnostics', hosts: ['instabug.com'] },
  // Ads networks
  { id: 'applovin', name: 'AppLovin', category: 'ads', match: ['Lcom/applovin/'], collects: 'Advertising ID, device info', hosts: ['applovin.com'] },
  { id: 'ironsource', name: 'ironSource / Unity LevelPlay', category: 'ads', match: ['Lcom/ironsource/'], collects: 'Advertising ID, device info' },
  { id: 'unity-ads', name: 'Unity Ads', category: 'ads', match: ['Lcom/unity3d/ads/', 'Lcom/unity3d/services/'], collects: 'Advertising ID, device info' },
  { id: 'vungle', name: 'Liftoff / Vungle', category: 'ads', match: ['Lcom/vungle/'], collects: 'Advertising ID, device info' },
  { id: 'inmobi', name: 'InMobi', category: 'ads', match: ['Lcom/inmobi/'], collects: 'Advertising ID, location' },
  { id: 'mintegral', name: 'Mintegral', category: 'ads', match: ['Lcom/mbridge/'], collects: 'Advertising ID, device info' },
  { id: 'pangle', name: 'Pangle', category: 'ads', match: ['Lcom/bytedance/sdk/openadsdk/'], collects: 'Advertising ID, device info' },
  { id: 'chartboost', name: 'Chartboost', category: 'ads', match: ['Lcom/chartboost/'], collects: 'Advertising ID, device info' },
  // Payments
  { id: 'razorpay', name: 'Razorpay', category: 'payments', match: ['Lcom/razorpay/'], collects: 'Payment info, phone/email', hosts: ['razorpay.com'] },
  { id: 'stripe', name: 'Stripe', category: 'payments', match: ['Lcom/stripe/android/'], collects: 'Payment info', hosts: ['stripe.com'] },
  { id: 'paypal', name: 'PayPal / Braintree', category: 'payments', match: ['Lcom/paypal/', 'Lcom/braintreepayments/'], collects: 'Payment info' },
  { id: 'paytm', name: 'Paytm', category: 'payments', match: ['Lcom/paytm/', 'Lnet/one97/paytm/'], collects: 'Payment info' },
  { id: 'phonepe', name: 'PhonePe', category: 'payments', match: ['Lcom/phonepe/'], collects: 'Payment info' },
  { id: 'cashfree', name: 'Cashfree', category: 'payments', match: ['Lcom/cashfree/'], collects: 'Payment info' },
  { id: 'payu', name: 'PayU', category: 'payments', match: ['Lcom/payu/'], collects: 'Payment info' },
  { id: 'adyen', name: 'Adyen', category: 'payments', match: ['Lcom/adyen/'], collects: 'Payment info' },
  { id: 'revenuecat', name: 'RevenueCat', category: 'payments', match: ['Lcom/revenuecat/purchases/'], collects: 'Purchase history', note: 'Wraps Google Play Billing / StoreKit.' },
  // Auth
  { id: 'auth0', name: 'Auth0', category: 'auth', match: ['Lcom/auth0/'], collects: 'Email, user IDs' },
  { id: 'msal', name: 'Microsoft Authentication (MSAL)', category: 'auth', match: ['Lcom/microsoft/identity/'], collects: 'Email, user IDs' },
  { id: 'appauth', name: 'AppAuth (OAuth)', category: 'auth', match: ['Lnet/openid/appauth/'] },
  { id: 'truecaller', name: 'Truecaller SDK', category: 'auth', match: ['Lcom/truecaller/android/sdk/'], collects: 'Phone number, name' },
  // Networking / data
  { id: 'okhttp', name: 'OkHttp', category: 'networking', match: ['Lokhttp3/'] },
  { id: 'retrofit', name: 'Retrofit', category: 'networking', match: ['Lretrofit2/'] },
  { id: 'volley', name: 'Volley', category: 'networking', match: ['Lcom/android/volley/'] },
  { id: 'ktor', name: 'Ktor client', category: 'networking', match: ['Lio/ktor/client/'] },
  { id: 'apollo', name: 'Apollo GraphQL', category: 'networking', match: ['Lcom/apollographql/'] },
  { id: 'socketio', name: 'Socket.IO', category: 'networking', match: ['Lio/socket/'] },
  { id: 'grpc', name: 'gRPC', category: 'networking', match: ['Lio/grpc/'] },
  { id: 'room', name: 'Room', category: 'database', match: ['Landroidx/room/'] },
  { id: 'realm', name: 'Realm', category: 'database', match: ['Lio/realm/'] },
  { id: 'sqlcipher', name: 'SQLCipher (encrypted DB)', category: 'database', match: ['Lnet/sqlcipher/', 'Lnet/zetetic/'] },
  { id: 'supabase', name: 'Supabase', category: 'database', match: ['Lio/github/jan/supabase/'], hosts: ['supabase.co'] },
  // Media / chat
  { id: 'glide', name: 'Glide', category: 'media', match: ['Lcom/bumptech/glide/'] },
  { id: 'exoplayer', name: 'ExoPlayer / Media3', category: 'media', match: ['Lcom/google/android/exoplayer2/', 'Landroidx/media3/'] },
  { id: 'agora', name: 'Agora (voice/video)', category: 'chat', match: ['Lio/agora/'], collects: 'Audio, video' },
  { id: 'twilio', name: 'Twilio', category: 'chat', match: ['Lcom/twilio/'], collects: 'Audio, video, messages' },
  { id: 'webrtc', name: 'WebRTC', category: 'chat', match: ['Lorg/webrtc/'] },
  { id: 'sendbird', name: 'Sendbird', category: 'chat', match: ['Lcom/sendbird/'], collects: 'Messages, user IDs' },
  { id: 'stream-chat', name: 'Stream Chat', category: 'chat', match: ['Lio/getstream/'], collects: 'Messages, user IDs' },
  { id: 'intercom', name: 'Intercom', category: 'chat', match: ['Lio/intercom/'], collects: 'Messages, user profile' },
  { id: 'zendesk', name: 'Zendesk', category: 'chat', match: ['Lzendesk/'], collects: 'Messages, user profile' },
  { id: 'freshchat', name: 'Freshchat', category: 'chat', match: ['Lcom/freshchat/'], collects: 'Messages, user profile' },
  // Maps / security / ML
  { id: 'mapbox', name: 'Mapbox', category: 'maps', match: ['Lcom/mapbox/'], collects: 'Location (when maps are used)', hosts: ['mapbox.com'] },
  { id: 'rootbeer', name: 'RootBeer (root detection)', category: 'security', match: ['Lcom/scottyab/rootbeer/'] },
  { id: 'tflite', name: 'TensorFlow Lite', category: 'ml', match: ['Lorg/tensorflow/lite/'] },
];

/** Hosts that are documentation / XML namespaces, not network endpoints. */
export const NOISE_HOSTS = [
  'schemas.android.com', 'www.w3.org', 'w3.org', 'ns.adobe.com', 'xmlpull.org', 'www.apache.org', 'apache.org', 'xml.org', 'www.xml.org',
  'json-schema.org', 'example.com', 'www.example.com', 'example.org', 'purl.org', 'xmlns.com', 'java.sun.com', 'xml.apache.org', 'github.com/square',
  'www.slf4j.org', 'slf4j.org', 'goo.gl', 'developer.android.com', 'developers.google.com', 'issuetracker.google.com', 'www.googleapis.com/auth',
  'plus.google.com', 'schema.org', 'ietf.org', 'tools.ietf.org', 'www.ietf.org', 'creativecommons.org', 'opensource.org', 'www.opensource.org',
  'iptc.org', 'cipa.jp', 'www.iec.ch', 'www.color.org', 'reactnative.dev', 'facebook.github.io', 'kotlinlang.org', 'flutter.dev', 'dart.dev', 'api.flutter.dev',
];

export interface SecretRule { kind: string; re: RegExp; severity: AuditSeverity; note: string }

export const SECRET_RULES: SecretRule[] = [
  { kind: 'Private key', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----(?:\\n|\\r|[\s])*[A-Za-z0-9+/=]{64}/g, severity: 'blocker', note: 'A private key shipped inside the app can be extracted by anyone.' },
  { kind: 'Stripe secret key', re: /\b(?:sk|rk)_live_[0-9a-zA-Z]{20,}/g, severity: 'blocker', note: 'Live Stripe secret keys allow charges/refunds on your account. Rotate it now and keep it server-side.' },
  { kind: 'AWS access key ID', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, severity: 'high', note: 'AWS credentials in an app are extractable. Use Cognito or a backend-issued, scoped token.' },
  { kind: 'Google OAuth client secret', re: /\bGOCSPX-[A-Za-z0-9_-]{28}\b/g, severity: 'high', note: 'OAuth client secrets must not be embedded in mobile apps (use PKCE).' },
  { kind: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{36}\b/g, severity: 'high', note: 'Revoke the token; it grants repository access.' },
  { kind: 'GitLab token', re: /\bglpat-[A-Za-z0-9_-]{20}\b/g, severity: 'high', note: 'Revoke the token; it grants repository access.' },
  { kind: 'Slack token', re: /\bxox[abprs]-[0-9A-Za-z-]{10,}/g, severity: 'high', note: 'Revoke it; it allows posting/reading in your Slack workspace.' },
  { kind: 'Slack webhook', re: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]+/g, severity: 'high', note: 'Anyone can post to your channel with this URL.' },
  { kind: 'SendGrid API key', re: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g, severity: 'high', note: 'Allows sending email as you. Keep it server-side.' },
  { kind: 'OpenAI API key', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}T3BlbkFJ[A-Za-z0-9_-]{20,}|\bsk-proj-[A-Za-z0-9_-]{40,}/g, severity: 'high', note: 'Billable AI key. Proxy AI calls through your backend.' },
  { kind: 'Anthropic API key', re: /\bsk-ant-[A-Za-z0-9_-]{30,}/g, severity: 'high', note: 'Billable AI key. Proxy AI calls through your backend.' },
  { kind: 'Mapbox secret token', re: /\bsk\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/g, severity: 'high', note: 'Secret (sk.) Mapbox tokens must stay server-side; apps use public pk. tokens.' },
  { kind: 'Twilio API key', re: /\bSK[0-9a-f]{32}\b/g, severity: 'medium', note: 'Looks like a Twilio API key SID; the secret must not ship in the app.' },
  { kind: 'Hard-coded JWT', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, severity: 'medium', note: 'A fixed bearer token in the build — check it is not a real user/admin session.' },
  { kind: 'Credentials in URL', re: /\bhttps?:\/\/[A-Za-z0-9._%+-]{2,}:[^@\s/"']{3,}@[A-Za-z0-9.-]+/g, severity: 'high', note: 'Username/password embedded in a URL.' },
  { kind: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g, severity: 'low', note: 'Normal for Firebase/Maps, but make sure it is restricted to this package name + signing certificate in Google Cloud.' },
  { kind: 'Generic secret assignment', re: /\b(?:api[_-]?key|api[_-]?secret|client[_-]?secret|secret[_-]?key|auth[_-]?token|access[_-]?token|password|passwd)["']?\s*[:=]\s*["'][A-Za-z0-9_\-+/=]{12,}["']/gi, severity: 'medium', note: 'Looks like a credential assigned in code/config. Confirm it is not a real secret.' },
];

/** Names that hint an endpoint is not production. */
export const NON_PROD = /(^|[.-])(dev|develop|staging|stage|stg|uat|qa|test|testing|sandbox|preprod|demo|local)([.-]|\d|$)|^localhost$|^10\.0\.2\.2$|^127\.|^192\.168\.|^10\.\d+\.|^172\.(1[6-9]|2\d|3[01])\./i;
