# Security checks (pick what applies)

1. **Login and session**: wrong password and unknown user give the same message; lockout or delay after
   repeated failures; password masked; logout really ends the session (Back, relaunch, deep link all land
   on login); session expiry; OTP reuse, expiry and attempt limit; reset does not reveal whether an account exists.
2. **Access control**: each role reaches only its own screens and data. Deep links to protected screens ask
   for login. Change ids (order, user, payment) to another user's: data must not show. Backend rules: Supabase
   RLS on every table with auth.uid() policies, or server-side checks on every endpoint.
3. **Data exposure**: `logcat` after login, payment and profile flows: no passwords, OTPs, tokens, card or ID
   numbers. Screens hide what the role should not see. Errors show no stack traces, SQL or server paths.
4. **Input handling**: in text fields try `<script>alert(1)</script>`, `"><img src=x onerror=alert(1)>`,
   `' OR '1'='1`, `../../etc/passwd`, very long text, emoji: rejected or stored and shown as plain text
   everywhere they are displayed. Uploads: wrong types (renamed .html/.exe) and oversized files refused.
5. **The APK** (`build_audit`): not debuggable or debug-signed in release; no cleartext traffic (or a
   network security config limited to dev hosts); exported components protected; backup off or scoped;
   no hard-coded keys; target SDK meets the Play requirement.
6. **Permissions**: only what the feature needs, asked when needed; the app stays safe when denied.
7. **Transport**: HTTPS only, certificate errors not ignored; tokens in secure storage (Keystore /
   flutter_secure_storage), not shared preferences.
8. **Business rules**: prices, quantities and totals can't be changed by the client (negative or zero,
   read-only values edited, approve or pay twice).
9. **Secrets in the repo**: gitleaks output (.shipwright/logs/scan_secrets.log) and git history.
10. **Dependencies**: osv-scanner output (.shipwright/logs/scan_deps.log): known-vulnerable versions.
