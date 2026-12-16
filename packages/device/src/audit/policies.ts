// Copied from mobpilot @ 342bef1: packages/build-audit/src/policies.ts
// Do not edit here except imports; update by copying again from MobPilot.
import type { PolicyRef } from './types';

/** Date the store rules below were last checked against the official pages. */
export const RULES_AS_OF = '2026-10-28';

/** Google Play's target API requirement for new apps and updates (since 31 Aug 2026, extension to 1 Nov 2026). */
export const PLAY_TARGET_SDK = 36;
/** Below this, existing apps stop being offered to new users on newer Android versions. */
export const PLAY_VISIBILITY_SDK = 35;

const PLAY = 'https://support.google.com/googleplay/android-developer/answer/';
const APPLE = 'https://developer.apple.com/app-store/review/guidelines/';
const play = (name: string, id: string): PolicyRef => ({ source: 'Google Play', name, url: `${PLAY}${id}` });
const android = (name: string, url: string): PolicyRef => ({ source: 'Android', name, url });
const apple = (name: string, anchor: string): PolicyRef => ({ source: 'Apple', name, url: `${APPLE}#${anchor}` });

export const POLICY = {
  targetApi: play('Target API level requirements', '11926878'),
  permissions: play('Permissions and APIs that access sensitive information', '9888170'),
  smsCallLog: play('Use of SMS or Call Log permission groups', '10208820'),
  backgroundLocation: play('Access to device location in the background', '9799150'),
  allFiles: play('Use of All files access (MANAGE_EXTERNAL_STORAGE)', '10467955'),
  queryAllPackages: play('Use of broad package visibility (QUERY_ALL_PACKAGES)', '10158779'),
  installPackages: play('Use of REQUEST_INSTALL_PACKAGES', '12085295'),
  photoVideo: play('Photo and video permissions', '16935362'),
  exactAlarm: android('Exact alarms are denied by default (Android 14)', 'https://developer.android.com/about/versions/14/changes/schedule-exact-alarms'),
  foregroundService: play('Foreground service and full-screen intent requirements', '13392821'),
  fullScreenIntent: { source: 'Google Play', name: 'Full-screen intent permission', url: `${PLAY}13392821#full_screen_intent` } as PolicyRef,
  fgsTypes: android('Foreground service types', 'https://developer.android.com/develop/background-work/services/fgs/service-types'),
  accessibility: play('Use of the AccessibilityService API', '10964491'),
  vpn: play('VpnService policy', '12564964'),
  adId: play('Advertising ID declaration', '6048248'),
  dataSafety: play('Data safety section', '10787469'),
  accountDeletion: play('Account deletion requirements', '13327111'),
  payments: play('Payments policy (Google Play Billing)', '9858738'),
  deviceAbuse: play('Device and network abuse', '9888379'),
  userData: play('User Data policy', '10144311'),
  prominentDisclosure: play('Prominent disclosure and consent', '11150561'),
  healthConnect: play('Health Connect permissions', '12991134'),
  bit64: android('64-bit requirement', 'https://developer.android.com/google/play/requirements/64-bit'),
  pageSize16k: android('Support 16 KB page sizes', 'https://developer.android.com/guide/practices/page-sizes'),
  packageVisibility: android('Package visibility', 'https://developer.android.com/training/package-visibility'),
  networkConfig: android('Network security configuration', 'https://developer.android.com/privacy-and-security/security-config'),
  cleartext: android('Cleartext communications', 'https://developer.android.com/privacy-and-security/risks/cleartext-communications'),
  debuggable: android('android:debuggable risk', 'https://developer.android.com/privacy-and-security/risks/android-debuggable'),
  backup: android('Backup best practices', 'https://developer.android.com/privacy-and-security/risks/backup-best-practices'),
  preparing: android('Prepare your app for release', 'https://developer.android.com/studio/publish/preparing'),
  photoPicker: android('Photo picker', 'https://developer.android.com/training/data-storage/shared/photopicker'),
  smsRetriever: android('SMS Retriever API (no SMS permission)', 'https://developers.google.com/identity/sms-retriever/overview'),

  appleExecCode: apple('2.5.2 Executable code', '2.5.2'),
  applePublicApis: apple('2.5.1 Public APIs only', '2.5.1'),
  appleIap: apple('3.1.1 In-App Purchase', 'in-app-purchase'),
  appleOtherPurchase: apple('3.1.3 Other purchase methods', 'other-purchase-methods'),
  appleMinFunctionality: apple('4.2 Minimum functionality', 'minimum-functionality'),
  appleLogin: apple('4.8 Login services', 'login-services'),
  appleDataCollection: apple('5.1.1 Data collection and storage', 'data-collection-and-storage'),
  appleAccountDeletion: apple('5.1.1(v) Account deletion', '5.1.1v'),
  appleDataUse: apple('5.1.2 Data use and sharing', 'data-use-and-sharing'),
  appleAtt: { source: 'Apple', name: 'App Tracking Transparency', url: 'https://developer.apple.com/documentation/apptrackingtransparency' } as PolicyRef,
  applePrivacyManifest: { source: 'Apple', name: 'Privacy manifest files', url: 'https://developer.apple.com/documentation/bundleresources/privacy-manifest-files' } as PolicyRef,
  appleSdkList: { source: 'Apple', name: 'Third-party SDK requirements', url: 'https://developer.apple.com/support/third-party-SDK-requirements/' } as PolicyRef,
  appleRequirements: { source: 'Apple', name: 'Upcoming requirements (Xcode / SDK)', url: 'https://developer.apple.com/news/upcoming-requirements/' } as PolicyRef,
} satisfies Record<string, PolicyRef>;

export type PolicyKey = keyof typeof POLICY;
