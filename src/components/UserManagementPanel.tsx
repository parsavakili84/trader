import React, { useCallback, useEffect, useState } from "react";
import {
  Users,
  UserPlus,
  Check,
  X,
  Trash2,
  Power,
  AlertCircle,
  Loader2,
  Mail,
  Server,
  Send,
  ShieldCheck,
  Clock,
  KeyRound,
} from "lucide-react";
import {
  approvePendingLogin,
  createAdminUser,
  deleteAdminUser,
  listAdminUsers,
  listPendingLogins,
  rejectPendingLogin,
  testSmtpServer,
  updateAdminUser,
  type ManagedUser,
  type PendingLoginItem,
  type SmtpStatus,
} from "../lib/authApi";

interface UserManagementPanelProps {
  lang: "en" | "fa";
}

export const UserManagementPanel: React.FC<UserManagementPanelProps> = ({ lang }) => {
  const isFa = lang === "fa";

  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [pendingLogins, setPendingLogins] = useState<PendingLoginItem[]>([]);
  const [smtpStatus, setSmtpStatus] = useState<SmtpStatus | null>(null);
  const [storageBackend, setStorageBackend] = useState<"firestore" | "local-fallback">("local-fallback");
  const [storageNotice, setStorageNotice] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // New user form states
  const [newUsername, setNewUsername] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newDisplayName, setNewDisplayName] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState<"member" | "admin">("member");
  const [creatingUser, setCreatingUser] = useState(false);

  // SMTP test states
  const [testEmail, setTestEmail] = useState("");
  const [testingSmtp, setTestingSmtp] = useState(false);
  const [smtpResult, setSmtpResult] = useState<{ ok: boolean; msg: string } | null>(null);

  // Action busy states
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [resetPassUserId, setResetPassUserId] = useState<string | null>(null);
  const [newResetPassword, setNewResetPassword] = useState("");

  // Second password approval modal states
  const [approvingReq, setApprovingReq] = useState<PendingLoginItem | null>(null);
  const [adminSecondPassword, setAdminSecondPassword] = useState("");
  const [approvingSubmitting, setApprovingSubmitting] = useState(false);

  const refreshData = useCallback(async () => {
    try {
      const [uRes, pRes] = await Promise.all([listAdminUsers(), listPendingLogins()]);
      setUsers(uRes.users);
      setStorageBackend(uRes.storageBackend);
      setStorageNotice(uRes.storageNotice);
      setSmtpStatus(uRes.smtpStatus);
      setPendingLogins(pRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load admin user data.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshData();
    // Poll pending logins every 5 seconds
    const id = window.setInterval(async () => {
      try {
        const p = await listPendingLogins();
        setPendingLogins(p);
      } catch {
        // ignore
      }
    }, 5000);
    return () => window.clearInterval(id);
  }, [refreshData]);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setActionSuccess(null);
    setCreatingUser(true);
    try {
      const created = await createAdminUser({
        username: newUsername.trim(),
        email: newEmail.trim(),
        displayName: newDisplayName.trim() || newUsername.trim(),
        password: newPassword,
        role: newRole,
      });
      setUsers((prev) => [created, ...prev]);
      setNewUsername("");
      setNewEmail("");
      setNewDisplayName("");
      setNewPassword("");
      setActionSuccess(
        isFa
          ? `کاربر ${created.username} با موفقیت ایجاد شد.`
          : `User ${created.username} was created successfully.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create user.");
    } finally {
      setCreatingUser(false);
    }
  };

  const handleStartApprove = (req: PendingLoginItem) => {
    setError(null);
    setApprovingReq(req);
    setAdminSecondPassword("");
  };

  const handleConfirmApprove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!approvingReq) return;
    if (!adminSecondPassword) {
      setError(isFa ? "لطفا رمز دوم مدیر را وارد نمایید." : "Please enter the Admin Second Password.");
      return;
    }
    setApprovingSubmitting(true);
    setError(null);
    try {
      const res = await approvePendingLogin(approvingReq.requestId, adminSecondPassword);
      if (res.otpDispatched) {
        setActionSuccess(
          isFa
            ? `ورود ${approvingReq.username} با رمز دوم تایید شد و کد ۶ رقمی به ${approvingReq.email} ارسال گردید.`
            : `Approved ${approvingReq.username} with Second Password; access code sent to ${approvingReq.email}.`
        );
      } else {
        setError(res.emailError || (isFa ? "تایید شد اما ارسال ایمیل ناموفق بود." : "Approved, but email delivery failed."));
      }
      setPendingLogins((prev) => prev.filter((p) => p.requestId !== approvingReq.requestId));
      setApprovingReq(null);
      setAdminSecondPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to approve login request.");
    } finally {
      setApprovingSubmitting(false);
    }
  };

  const handleRejectLogin = async (requestId: string) => {
    setError(null);
    setProcessingId(requestId);
    try {
      await rejectPendingLogin(requestId);
      setPendingLogins((prev) => prev.filter((p) => p.requestId !== requestId));
      setActionSuccess(isFa ? "درخواست ورود رد شد." : "Login request rejected.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reject login request.");
    } finally {
      setProcessingId(null);
    }
  };

  const handleToggleUser = async (user: ManagedUser) => {
    setError(null);
    try {
      const updated = await updateAdminUser(user.userId, { active: !user.active });
      setUsers((prev) => prev.map((u) => (u.userId === user.userId ? updated : u)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update user status.");
    }
  };

  const handleSaveResetPassword = async (userId: string) => {
    if (newResetPassword.length < 8) {
      setError(isFa ? "رمز عبور جدید باید حداقل ۸ کاراکتر باشد." : "Password must be at least 8 characters.");
      return;
    }
    setError(null);
    try {
      await updateAdminUser(userId, { newPassword: newResetPassword });
      setResetPassUserId(null);
      setNewResetPassword("");
      setActionSuccess(isFa ? "رمز عبور کاربر تغییر کرد." : "Password updated successfully.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reset password.");
    }
  };

  const handleDeleteUser = async (userId: string) => {
    setError(null);
    try {
      await deleteAdminUser(userId);
      setUsers((prev) => prev.filter((u) => u.userId !== userId));
      setConfirmDeleteId(null);
      setActionSuccess(isFa ? "کاربر با موفقیت حذف گردید." : "User deleted successfully.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete user.");
    }
  };

  const handleTestSmtp = async () => {
    setTestingSmtp(true);
    setSmtpResult(null);
    try {
      const res = await testSmtpServer(testEmail.trim() || undefined);
      if (res.ok) {
        setSmtpResult({
          ok: true,
          msg: isFa
            ? "ارتباط با سرور SMTP با موفقیت برقرار شد."
            : "SMTP connection verified successfully.",
        });
      } else {
        setSmtpResult({
          ok: false,
          msg: res.error || (isFa ? "خطا در اتصال به سرور SMTP." : "SMTP connection failed."),
        });
      }
    } finally {
      setTestingSmtp(false);
    }
  };

  return (
    <div dir={isFa ? "rtl" : "ltr"} className="space-y-4 text-xs text-[#F2ECE1]" data-testid="user-management-panel">
      {/* SMTP & Storage Status Header */}
      <div className="rounded-md border border-[#2F2A24] bg-[#141210] p-3.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Server className={`h-4 w-4 ${smtpStatus?.configured ? "text-[#2F9E7F]" : "text-[#D4A44A]"}`} />
            <span className="font-semibold text-[#F2ECE1]">
              {isFa ? "وضعیت سرور ارسال ایمیل (SMTP):" : "SMTP Server Status:"}
            </span>
            <span className={`px-2 py-0.5 rounded font-mono text-[11px] font-medium ${smtpStatus?.configured ? "bg-[#2F9E7F]/15 text-[#6FD4B8] border border-[#2F9E7F]/40" : "bg-[#D18A3B]/15 text-[#E5B87A] border border-[#D18A3B]/40"}`}>
              {smtpStatus?.configured
                ? isFa
                  ? "فعال و آماده"
                  : `Configured (${smtpStatus.host}:${smtpStatus.port})`
                : isFa
                  ? "تنظیم‌نشده (ورود اعضا مسدود است)"
                  : "Not Configured (Members Blocked)"}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <input
              type="email"
              value={testEmail}
              onChange={(e) => setTestEmail(e.target.value)}
              placeholder={isFa ? "ایمیل تست (اختیاری)" : "Test recipient email"}
              className="rounded border border-[#2F2A24] bg-[#121110] px-2 py-1 text-xs text-[#F2ECE1] placeholder:text-[#847A6C] w-44 focus:border-[#D4A44A] focus:outline-none"
            />
            <button
              type="button"
              onClick={() => void handleTestSmtp()}
              disabled={testingSmtp || !smtpStatus?.configured}
              className="inline-flex items-center gap-1 rounded border border-[#2F2A24] bg-[#1A1816] px-2.5 py-1 text-xs text-[#F2ECE1] hover:border-[#D4A44A] disabled:opacity-50"
            >
              {testingSmtp ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
              <span>{isFa ? "تست SMTP" : "Test SMTP"}</span>
            </button>
          </div>
        </div>

        {smtpResult && (
          <p className={`text-[11px] ${smtpResult.ok ? "text-[#2F9E7F]" : "text-[#C85A4E]"}`}>
            {smtpResult.msg}
          </p>
        )}
      </div>

      {/* Global Alerts */}
      {error && (
        <div role="alert" className="rounded-md border border-[#C85A4E]/45 bg-[#C85A4E]/12 px-3 py-2 text-xs text-[#E59288] flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0 text-[#C85A4E]" />
          <span>{error}</span>
        </div>
      )}

      {actionSuccess && (
        <div role="status" className="rounded-md border border-[#2F9E7F]/45 bg-[#2F9E7F]/12 px-3 py-2 text-xs text-[#6FD4B8] flex items-center gap-2">
          <Check className="h-4 w-4 shrink-0 text-[#2F9E7F]" />
          <span>{actionSuccess}</span>
        </div>
      )}

      {/* Pending Login Requests Queue (STAGE 2 APPROVALS) */}
      <div className="rounded-md border border-[#D4A44A]/35 bg-[#D4A44A]/8 p-3.5 space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-[#E2B862]">
            <Clock className="h-4 w-4" />
            <span>{isFa ? "درخواست‌های ورود در انتظار تایید مدیر" : "Pending Login Requests (Awaiting Approval)"}</span>
            <span className="rounded-full bg-[#D4A44A]/20 px-2 py-0.5 text-[10.5px] font-mono text-[#E2B862]">
              {pendingLogins.length}
            </span>
          </div>
        </div>

        {pendingLogins.length === 0 ? (
          <p className="text-[#847A6C] text-xs py-1">
            {isFa ? "هیچ درخواست ورودی در حال حاضر در انتظار نیست." : "No pending login requests at this moment."}
          </p>
        ) : (
          <div className="divide-y divide-[#D4A44A]/20">
            {pendingLogins.map((req) => (
              <div key={req.requestId} className="py-2.5 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-[#F2ECE1]">{req.username}</span>
                    <span className="text-[#847A6C] font-mono text-[11px]">&lt;{req.email}&gt;</span>
                  </div>
                  <p className="text-[10.5px] text-[#847A6C] font-mono">
                    IP: {req.ip} • {new Date(req.createdAtMs).toLocaleTimeString()}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={processingId === req.requestId}
                    onClick={() => handleStartApprove(req)}
                    className="inline-flex items-center gap-1.5 rounded bg-[#2F9E7F] hover:bg-[#3BB391] px-3 py-1.5 text-xs font-semibold text-[#121110] disabled:opacity-50 transition-colors"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>{isFa ? "تایید با رمز دوم" : "Approve with 2nd Pass"}</span>
                  </button>

                  <button
                    type="button"
                    disabled={processingId === req.requestId}
                    onClick={() => void handleRejectLogin(req.requestId)}
                    className="inline-flex items-center gap-1 rounded border border-[#C85A4E]/50 bg-[#C85A4E]/12 hover:bg-[#C85A4E]/25 px-2.5 py-1.5 text-xs text-[#E59288] disabled:opacity-50 transition-colors"
                  >
                    <X className="h-3.5 w-3.5" />
                    <span>{isFa ? "رد درخواست" : "Reject"}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Modal Prompt to Enter Admin Second Password */}
        {approvingReq && (
          <form
            onSubmit={handleConfirmApprove}
            className="rounded-md border border-[#2F9E7F]/50 bg-[#141210] p-3 space-y-2.5 mt-2"
          >
            <div className="flex items-center justify-between text-xs text-[#6FD4B8] font-semibold">
              <span className="flex items-center gap-1.5">
                <KeyRound className="h-4 w-4" />
                {isFa
                  ? `تایید ورود ${approvingReq.username} با رمز دوم مدیر`
                  : `Confirm Login for ${approvingReq.username} with Second Password`}
              </span>
              <button
                type="button"
                onClick={() => setApprovingReq(null)}
                className="text-[#847A6C] hover:text-[#F2ECE1]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-[11px] text-[#A69B8A] leading-relaxed">
              {isFa
                ? "جهت تایید نهایی و صدور کد یکبارمصرف به ایمیل کاربر، رمز دوم مدیر (متفاوت با رمز اول) را وارد فرمایید:"
                : "To confirm and send the OTP to the user, enter the Admin Second Password (different from primary password):"}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="password"
                value={adminSecondPassword}
                onChange={(e) => setAdminSecondPassword(e.target.value)}
                placeholder={isFa ? "رمز دوم مدیر را وارد نمایید..." : "Enter Admin Second Password..."}
                required
                autoFocus
                className="flex-1 min-w-[200px] rounded border border-[#2F2A24] bg-[#121110] px-3 py-1.5 text-xs text-[#F2ECE1] placeholder:text-[#847A6C] focus:border-[#2F9E7F] focus:outline-none"
              />
              <button
                type="submit"
                disabled={approvingSubmitting || !adminSecondPassword}
                className="inline-flex items-center gap-1 rounded bg-[#2F9E7F] hover:bg-[#3BB391] px-3 py-1.5 text-xs font-semibold text-[#121110] disabled:opacity-50"
              >
                {approvingSubmitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
                <span>{isFa ? "تایید قطعی و ارسال OTP" : "Confirm & Send OTP"}</span>
              </button>
              <button
                type="button"
                onClick={() => setApprovingReq(null)}
                className="rounded border border-[#2F2A24] bg-[#1A1816] px-2.5 py-1.5 text-xs text-[#A69B8A] hover:bg-[#221F1C]"
              >
                {isFa ? "انصراف" : "Cancel"}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Create New User Form */}
      <form onSubmit={handleCreateUser} className="rounded-md border border-[#2F2A24] bg-[#141210] p-3.5 space-y-3">
        <div className="flex items-center gap-2 font-semibold text-[#F2ECE1]">
          <UserPlus className="h-3.5 w-3.5 text-[#D4A44A]" />
          <span>{isFa ? "ایجاد کاربر جدید" : "Create New User Account"}</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-2.5">
          <input
            type="text"
            value={newUsername}
            onChange={(e) => setNewUsername(e.target.value)}
            placeholder={isFa ? "نام کاربری (حداقل ۳ کاراکتر)" : "Username (e.g. analyst1)"}
            required
            className="rounded border border-[#2F2A24] bg-[#121110] px-2.5 py-1.5 text-xs text-[#F2ECE1] placeholder:text-[#847A6C] focus:border-[#D4A44A] focus:outline-none"
          />
          <input
            type="email"
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            placeholder={isFa ? "ایمیل کاربر (جهت ارسال کد)" : "User Email (for OTP code)"}
            required
            className="rounded border border-[#2F2A24] bg-[#121110] px-2.5 py-1.5 text-xs text-[#F2ECE1] placeholder:text-[#847A6C] focus:border-[#D4A44A] focus:outline-none"
          />
          <input
            type="text"
            value={newDisplayName}
            onChange={(e) => setNewDisplayName(e.target.value)}
            placeholder={isFa ? "نام نمایشی (اختیاری)" : "Display Name"}
            className="rounded border border-[#2F2A24] bg-[#121110] px-2.5 py-1.5 text-xs text-[#F2ECE1] placeholder:text-[#847A6C] focus:border-[#D4A44A] focus:outline-none"
          />
          <input
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder={isFa ? "رمز عبور (حداقل ۸ کاراکتر)" : "Password (min 8 chars)"}
            required
            className="rounded border border-[#2F2A24] bg-[#121110] px-2.5 py-1.5 text-xs text-[#F2ECE1] placeholder:text-[#847A6C] focus:border-[#D4A44A] focus:outline-none"
          />
          <select
            value={newRole}
            onChange={(e) => setNewRole(e.target.value as "member" | "admin")}
            className="rounded border border-[#2F2A24] bg-[#121110] px-2.5 py-1.5 text-xs text-[#F2ECE1] focus:border-[#D4A44A] focus:outline-none"
          >
            <option value="member">{isFa ? "عضو معمولی (Member)" : "Member"}</option>
            <option value="admin">{isFa ? "مدیر (Admin)" : "Administrator"}</option>
          </select>
        </div>

        <button
          type="submit"
          disabled={creatingUser}
          className="inline-flex items-center gap-1.5 rounded-md bg-[#D4A44A] px-3.5 py-1.5 text-xs font-semibold text-[#121110] hover:bg-[#E2B862] disabled:opacity-60 transition-colors"
        >
          {creatingUser ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserPlus className="h-3.5 w-3.5" />}
          <span>{isFa ? "ایجاد حساب کاربری" : "Create Account"}</span>
        </button>
      </form>

      {/* Users Table */}
      <div className="rounded-md border border-[#2F2A24] bg-[#141210] overflow-hidden">
        <div className="px-3.5 py-2.5 border-b border-[#2F2A24] flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-[#F2ECE1]">
            <Users className="h-3.5 w-3.5 text-[#D4A44A]" />
            <span>{isFa ? "کاربران تعریف‌شده" : "Managed User Accounts"}</span>
          </div>
          <span className="text-[11px] text-[#847A6C] font-mono">
            {users.length} {isFa ? "کاربر" : "users"}
          </span>
        </div>

        {loading ? (
          <div className="p-6 flex items-center justify-center gap-2 text-[#847A6C]">
            <Loader2 className="h-4 w-4 animate-spin text-[#D4A44A]" />
            <span>{isFa ? "در حال دریافت کاربران..." : "Loading users..."}</span>
          </div>
        ) : users.length === 0 ? (
          <div className="p-6 text-center text-[#847A6C]">
            {isFa
              ? "هنوز هیچ حساب کاربری ایجاد نشده است. کاربر جدید را از فرم بالا تعریف کنید."
              : "No user accounts created yet. Add a user using the form above."}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table dir="ltr" className="w-full text-left text-[11.5px] font-mono tabular-nums border-collapse">
              <thead>
                <tr className="border-b border-[#2F2A24] bg-[#1A1816] text-[10px] font-sans text-[#847A6C]">
                  <th className="py-2 px-3">{isFa ? "نام کاربری" : "Username"}</th>
                  <th className="py-2 px-3">{isFa ? "ایمیل" : "Email"}</th>
                  <th className="py-2 px-3">{isFa ? "نقش" : "Role"}</th>
                  <th className="py-2 px-3">{isFa ? "وضعیت" : "Status"}</th>
                  <th className="py-2 px-3">{isFa ? "آخرین ورود" : "Last Login"}</th>
                  <th className="py-2 px-3 text-right">{isFa ? "عملیات" : "Actions"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#2F2A24]/70">
                {users.map((u) => (
                  <tr key={u.userId} className="hover:bg-[#221F1C]/40">
                    <td className="py-2 px-3 font-sans font-medium text-[#F2ECE1]">
                      <div>{u.username}</div>
                      {u.displayName && u.displayName !== u.username && (
                        <div className="text-[10px] text-[#847A6C]">{u.displayName}</div>
                      )}
                    </td>
                    <td className="py-2 px-3 text-[#A69B8A] font-mono text-[11px]">{u.email}</td>
                    <td className="py-2 px-3 font-sans">
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${u.role === "admin" ? "bg-[#D4A44A]/20 text-[#E2B862]" : "bg-[#221F1C] text-[#A69B8A]"}`}>
                        {u.role.toUpperCase()}
                      </span>
                    </td>
                    <td className="py-2 px-3 font-sans">
                      {u.active ? (
                        <span className="text-[#2F9E7F]">Active</span>
                      ) : (
                        <span className="text-[#D18A3B]">Paused</span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-[#847A6C] text-[10.5px]">
                      {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleDateString() : "Never"}
                    </td>
                    <td className="py-2 px-3 text-right whitespace-nowrap space-x-1.5">
                      <button
                        type="button"
                        onClick={() => void handleToggleUser(u)}
                        aria-label="Toggle user status"
                        className="inline-flex items-center gap-1 rounded border border-[#2F2A24] bg-[#1A1816] px-2 py-1 text-[10.5px] font-sans text-[#F2ECE1] hover:border-[#D4A44A]"
                      >
                        <Power className="h-3 w-3" />
                        <span>{u.active ? "Pause" : "Activate"}</span>
                      </button>

                      {resetPassUserId === u.userId ? (
                        <div className="inline-flex items-center gap-1">
                          <input
                            type="password"
                            value={newResetPassword}
                            onChange={(e) => setNewResetPassword(e.target.value)}
                            placeholder="New pass"
                            className="rounded border border-[#D4A44A] bg-[#121110] px-1.5 py-0.5 text-[10px] text-[#F2ECE1] w-20"
                          />
                          <button
                            type="button"
                            onClick={() => void handleSaveResetPassword(u.userId)}
                            className="rounded bg-[#D4A44A] px-1.5 py-0.5 text-[10px] font-sans text-[#121110] font-bold"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setResetPassUserId(null)}
                            className="text-[#847A6C] text-[10px]"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setResetPassUserId(u.userId)}
                          aria-label="Reset password"
                          className="inline-flex items-center gap-1 rounded border border-[#2F2A24] bg-[#1A1816] px-2 py-1 text-[10.5px] font-sans text-[#F2ECE1] hover:border-[#D4A44A]"
                        >
                          <KeyRound className="h-3 w-3" />
                          <span>Reset</span>
                        </button>
                      )}

                      {confirmDeleteId === u.userId ? (
                        <button
                          type="button"
                          onClick={() => void handleDeleteUser(u.userId)}
                          className="inline-flex items-center gap-1 rounded border border-[#C85A4E] bg-[#C85A4E]/20 px-2 py-1 text-[10.5px] font-sans text-[#E59288]"
                        >
                          Confirm
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(u.userId)}
                          aria-label={`Delete ${u.username}`}
                          className="inline-flex items-center gap-1 rounded border border-[#2F2A24] bg-[#1A1816] px-2 py-1 text-[10.5px] font-sans text-[#E59288] hover:border-[#C85A4E]"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
