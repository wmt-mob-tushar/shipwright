/**
 * Argument checks for values that reach `adb` or the device shell. From MobPilot core-engine (mobpilot @ 342bef1).
 *
 * `adb shell a b c` joins its arguments into ONE command line that the device's shell parses, so an unchecked
 * value such as `com.app; reboot` runs a second command on the device. Every serial and package name from outside
 * goes through these checks first.
 */
export class BadRequestError extends Error {
  override readonly name = 'BadRequestError';
}

// USB serials, emulator-5554, 192.168.1.5:5555, adb-XYZ._adb-tls-connect._tcp (wireless pairing).
const SERIAL = /^[A-Za-z0-9._:-]{1,128}$/;
// Java package rules as Android applies them: at least two segments, each starting with a letter.
const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

export function assertSerial(id: string): string {
  if (!SERIAL.test(id) || id.startsWith('-')) throw new BadRequestError(`Invalid device id: ${JSON.stringify(id)}`);
  return id;
}

export function assertPackageName(pkg: string): string {
  if (pkg.length > 255 || !PACKAGE.test(pkg))
    throw new BadRequestError(`Invalid Android package name: ${JSON.stringify(pkg)}`);
  return pkg;
}

export const isValidPackageName = (pkg: string): boolean => pkg.length <= 255 && PACKAGE.test(pkg);
