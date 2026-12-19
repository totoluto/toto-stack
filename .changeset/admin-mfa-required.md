---
"toto-stack": major
"create-toto-app": major
---

Require two-factor authentication for admins as well as owners. An owner or admin without MFA gets the new `mfa-setup` state (with a QR code) after the password step and signs in only after enrolling through `POST /api/auth/login/enroll`. Existing sessions and API keys of owners/admins without MFA stop authenticating, and `POST /api/account/mfa/disable` answers `403 MFA_REQUIRED` for them. The template's sign-in screen handles the enrollment and its settings hide the turn-off for these accounts.
