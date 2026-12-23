# Market Radar — Username/Password Authentication & Admin-Approved SMTP 2FA Gate

Replace Google OAuth completely with a secure two-stage authentication system:
1. **Stage 1**: Username & Password authentication (with salted `scrypt` password hashing and brute-force protection).
2. **Stage 2**: Admin approval of the login request, followed by automatic dispatch of a 6-digit OTP verification code to the user's email via **SMTP**.
3. **Admin User Management**: Admin console in Settings to create, view, pause, reset passwords, or delete member accounts.
4. **Environment Variables**: Master admin credentials and SMTP server settings configured via server environment secrets.

---

## 1. User Decisions & Security Architecture

### Confirmed Decisions from Clarification
- **Google OAuth Removal**: Google login is completely removed from the frontend and backend. No Google Cloud credentials or OAuth popups required.
- **Stage 1 (Credentials)**: Users log in using their assigned `username` and `password`. The primary admin account is seeded via `APP_ADMIN_USER` and `APP_ADMIN_PASS` in server secrets (with fallback one-time bootstrap if unset).
- **Stage 2 (Admin Approval + SMTP Email Code)**:
  - After entering valid credentials, the session enters `approval_pending` state.
  - A notification is sent to the Admin email (`SMTP_ADMIN_EMAIL`), and the request appears live in the Admin dashboard.
  - Upon Admin approval, a single-use 6-digit OTP code (valid for 10 minutes) is generated and dispatched to the user's registered email address via SMTP.
  - The user enters the 6-digit OTP code on the login screen to complete authentication and receive the signed `HttpOnly` session cookie.
- **Unconfigured SMTP Guard**: If SMTP server credentials (`SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, etc.) are missing, Stage 2 displays an alert and blocks verification until secrets are set.
- **Account Provisioning**: Only the Admin can create new member accounts (username, display name, user email, initial password) inside the Admin panel.
- **Data Persistence & Sync**: User preferences, AI model memory, training runs, paper trades, and chart drawings are synced under `/api/sync/*` keyed by the user's authenticated `userId` / `username`.

---

## 2. Environment Variables & SMTP Setup

The following secrets will be declared in `.env.example` and configured in **Settings > Secrets**:

| Variable | Description | Example |
| :--- | :--- | :--- |
| `APP_ADMIN_USER` | Master Admin username | `admin` |
| `APP_ADMIN_PASS` | Master Admin password (min 8 chars) | `StrongAdminPass2026!` |
| `APP_ADMIN_EMAIL` | Admin email address for login approval notifications | `admin@example.com` |
| `SMTP_HOST` | SMTP server hostname | `smtp.gmail.com` or `smtp.mailgun.org` |
| `SMTP_PORT` | SMTP port (465 for SSL, 587 for TLS) | `587` |
| `SMTP_SECURE` | Set `true` for port 465, `false` for port 587/STARTTLS | `false` |
| `SMTP_USER` | SMTP authentication username / email | `notifications@example.com` |
| `SMTP_PASS` | SMTP authentication password or App Password | `app-specific-password` |
| `SMTP_FROM` | From sender address shown in emails | `"Market Radar" <no-reply@example.com>` |
| `SESSION_SECRET` | HMAC cookie signing secret (auto-generated if unset) | `64-char-hex-string` |

---

## 3. Detailed Component & Flow Specifications

### Flow 1: Stage 1 — Username & Password Login
1. User enters `username` and `password`.
2. Server verifies credentials:
   - Compares against `APP_ADMIN_USER` / `APP_ADMIN_PASS` in constant time for the Master Admin.
   - If not master, queries `appUsers` collection, checks if account is active, and verifies password using `crypto.scryptSync` + `crypto.timingSafeEqual`.
3. Failed attempts increment IP/user lockout counter (5 failures = 5-minute escalating lockout).
4. On success:
   - If user is Admin and no separate email is required, Admin can proceed or also receive OTP to `APP_ADMIN_EMAIL`.
   - For members, server creates a pending login request `{ requestId, userId, username, email, requestedAt, approved: false }` and returns `{ stage: 'awaiting_approval', requestId }`.

### Flow 2: Stage 2 — Admin Approval & Email OTP Dispatch
1. **Admin Notification**:
   - An email is dispatched via SMTP to `APP_ADMIN_EMAIL` notifying of the login attempt:
     - User: `username` (`email`)
     - Time, IP address, Device/User-Agent
     - Direct approval link / button or action in Admin panel.
   - If Admin is currently logged into the app, a live notification / badge appears in the Admin panel.
2. **Approval Action**:
   - Admin approves the request (via secure one-time approval token endpoint or from the Admin Console).
   - Once approved, server generates a cryptographic 6-digit OTP code (e.g. `849201`, hash stored with 10-minute expiry).
   - Server dispatches an email via SMTP to the user's registered email with the subject `"Your Market Radar Access Code: 849201"`.
3. **User Verification**:
   - User screen auto-polls or receives approval update and displays the 6-digit OTP input form.
   - User enters the 6-digit code.
   - Server verifies code hash, invalidates the OTP, upgrades session to `stage: 'authenticated'`, issues signed `HttpOnly` cookie, and unlocks the workspace.

### Flow 3: In-App User Management Console (Admin Only)
- Accessible in Settings modal under **User Management** (replaces old Passcodes tab).
- Features:
  - **Create User**: Username (alphanumeric 3-30 chars), Email address, Display Name, Initial Password, Active status.
  - **List Users**: Shows username, email, role (`admin` / `member`), active status, last login time, created time.
  - **Actions**: Toggle Active/Deactivated, Reset Password, Delete Account.
  - **Pending Login Requests Queue**: Real-time list of pending user logins with one-click **Approve & Send Email Code** or **Reject** buttons.
  - **SMTP Diagnostics**: Test connection button to verify SMTP connectivity and send a test email.

### Flow 4: Workspace & AI Sync Integration
- `/api/sync/*` routes updated to key data strictly by `req.authSession.userId` (sanitized alphanumeric string).
- Client sync layer continues to persist AI model memory, historical training runs, user preferences, drawings, and paper trades seamlessly to server storage (Firestore or local fallback store).

---

## 4. Implementation Steps & File Structure

1. **Email Service (`server/emailService.ts`)**:
   - Install `nodemailer` and `@types/nodemailer`.
   - Implement `sendAdminLoginNotice({ username, email, ip, userAgent, approveUrl })`.
   - Implement `sendUserOtpEmail({ toEmail, username, otpCode, expiresMinutes })`.
   - Implement `testSmtpConnection()`.
   - Safe error handling with descriptive logging when SMTP is offline or credentials fail.

2. **Security & Storage Layer (`server/authSecurity.ts` & `server/authStore.ts`)**:
   - Remove Google OAuth helpers, state nonces, and callback HTML renderers.
   - Add user password hashing (`hashPassword`, `verifyPasswordHash`).
   - Add 6-digit OTP generation and hashing (`generateOtpCode`, `hashOtp`, `verifyOtp`).
   - Update `AuthAndSyncStore`:
     - Schema for `appUsers`: `{ userId, username, email, displayName, salt, hash, role, active, createdAt, lastLoginAt }`.
     - Schema for `loginRequests`: `{ requestId, userId, username, email, otpHash, otpExpiresAtMs, approved, approvedAt, rejected, createdAt }`.
     - Seed initial admin or accept `APP_ADMIN_USER` / `APP_ADMIN_PASS`.

3. **Express Routes (`server/authRoutes.ts` & `server.ts`)**:
   - Replace `/api/auth/passcode` and `/api/auth/google/*` with:
     - `POST /api/auth/login` (username & password check -> stage 1).
     - `GET /api/auth/login-status/:requestId` (polls approval status).
     - `POST /api/auth/verify-otp` (submits 6-digit code -> authenticated session).
     - `POST /api/auth/approve-login/:requestId` (Admin one-click approval).
     - `GET /api/admin/users`, `POST /api/admin/users`, `PATCH /api/admin/users/:userId`, `DELETE /api/admin/users/:userId`.
     - `GET /api/admin/pending-logins`, `POST /api/admin/pending-logins/:requestId/approve`, `POST /api/admin/pending-logins/:requestId/reject`.
     - `POST /api/admin/smtp-test`.
   - Clean up `/auth/callback*` routes.

4. **Frontend Components & API (`src/`)**:
   - `src/lib/authApi.ts`: Updated API client for login, approval polling, OTP submission, user management, and SMTP testing.
   - `src/components/AuthGate.tsx`: Redesigned Access Vault:
     - Stage 1: Username & Password form.
     - Stage 2: Pending Admin Approval state (live animated indicator) -> 6-digit OTP input.
     - SMTP Unconfigured warning banner if server reports SMTP is not set up.
     - Full English and Persian RTL parity.
   - `src/components/UserManagementPanel.tsx`: Dedicated Admin UI for users and pending approvals.
   - `src/components/SetupWizard.tsx` & `src/App.tsx`: Header user chip displaying `username` instead of Google profile.

5. **Automated Verification**:
   - Unit tests covering password hashing, OTP verification, and session state transitions.
   - Production build (`npm run build`, `compile_applet`, `lint_applet`).
   - Playwright browser testing of Stage 1 login and Stage 2 OTP UI states in English and Persian.
