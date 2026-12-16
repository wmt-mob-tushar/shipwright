# Email, SMS and OTP
- Exercise the real message. Do not shortcut by calling the reset endpoint or reading the database: that skips the template, recipient, link and token you are testing.
- Check the content, not just arrival: subject, sender, recipient, language, correct name and data, links pointing to the right domain and path, no broken images or raw template variables.
- **Links and codes:** work once, expire on time, old ones die when a new one is sent, wrong code handled, attempt limit, resend limit, cannot be used by another account.
- Use a unique test address per case and filter by recipient. Wait by polling, never a fixed sleep. Read the code using its label and reject ambiguous matches.
- A preview does not prove how Outlook or Gmail renders it, and SPF/DKIM/DMARC need a real receiving server. Say what was not verified.
