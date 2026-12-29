import React, { useCallback, useEffect, useState } from "react";
import {
  Users,
  UserPlus,
  Check,
  Trash2,
  Power,
  AlertCircle,
  Loader2,
  Mail,
  Server,
  Send,
  Pencil,
  KeyRound,
} from "lucide-react";
import {
  createAdminUser,
  deleteAdminUser,
  listAdminUsers,
  testSmtpServer,
  updateAdminUser,
  type AuthRole,
  type ManagedUser,
  type SmtpStatus,
} from "../lib/authApi";

interface UserManagementPanelProps {
  lang: "en" | "fa";
}

export const UserManagementPanel: React.FC<UserManagementPanelProps> = ({
  lang,
}) => {
  const isFa = lang === "fa";

  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [smtpStatus, setSmtpStatus] = useState<SmtpStatus | null>(null);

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
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [resetPassUserId, setResetPassUserId] = useState<string | null>(null);
  const [newResetPassword, setNewResetPassword] = useState("");
  const [editUserId, setEditUserId] = useState<string | null>(null);
  const [editEmail, setEditEmail] = useState("");
  const [editDisplayName, setEditDisplayName] = useState("");

  const refreshData = useCallback(async () => {
    try {
      const uRes = await listAdminUsers();
      setUsers(uRes.users);
      setSmtpStatus(uRes.smtpStatus);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load admin user data.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshData();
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

  const handleToggleUser = async (user: ManagedUser) => {
    setError(null);
    try {
      const updated = await updateAdminUser(user.userId, { active: !user.active });
      setUsers((prev) => prev.map((u) => (u.userId === user.userId ? updated : u)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update user status.");
    }
  };

  const handleChangeRole = async (user: ManagedUser, role: AuthRole) => {
    if (user.role === role) return;
    setError(null);
    try {
      const updated = await updateAdminUser(user.userId, { role });
      setUsers((prev) => prev.map((u) => (u.userId === user.userId ? updated : u)));
      setActionSuccess(isFa ? "نقش کاربر بروزرسانی شد." : "User role updated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update user role.");
    }
  };

  const handleSaveProfile = async (user: ManagedUser) => {
    const email = editEmail.trim();
    if (!email || !email.includes("@")) {
      setError(isFa ? "آدرس ایمیل معتبر وارد کنید." : "Please enter a valid email address.");
      return;
    }
    setError(null);
    try {
      const updated = await updateAdminUser(user.userId, {
        displayName: editDisplayName.trim() || user.username,
        email,
      });
      setUsers((prev) => prev.map((u) => (u.userId === user.userId ? updated : u)));
      setEditUserId(null);
      setActionSuccess(isFa ? "اطلاعات کاربر بروزرسانی شد." : "User profile updated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update user profile.");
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
    <div dir={isFa ? "rtl" : "ltr"} className="space-y-4 text-xs text-rm-ink" data-testid="user-management-panel">
      {/* SMTP & Storage Status Header */}
      <div className="rounded-md border border-rm-border bg-rm-header p-3.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Server className={`h-4 w-4 ${smtpStatus?.configured ? "text-rm-jade" : "text-rm-accent"}`} />
            <span className="font-semibold text-rm-ink">
              {isFa ? "وضعیت سرور ارسال ایمیل (SMTP):" : "SMTP Server Status:"}
            </span>
            <span className={`px-2 py-0.5 rounded font-mono text-[11px] font-medium ${smtpStatus?.configured ? "bg-rm-jade/15 text-rm-jade-ink border border-rm-jade/40" : "bg-rm-amber/15 text-rm-amber-ink border border-rm-amber/40"}`}>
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
              className="rounded border border-rm-border bg-rm-canvas px-2 py-1 text-xs text-rm-ink placeholder:text-rm-subtle w-44 focus:border-rm-accent focus:outline-none"
            />
            <button
              type="button"
              onClick={() => void handleTestSmtp()}
              disabled={testingSmtp || !smtpStatus?.configured}
              className="inline-flex items-center gap-1 rounded border border-rm-border bg-rm-surface px-2.5 py-1 text-xs text-rm-ink hover:border-rm-accent disabled:opacity-50"
            >
              {testingSmtp ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
              <span>{isFa ? "تست SMTP" : "Test SMTP"}</span>
            </button>
          </div>
        </div>

        {smtpResult && (
          <p className={`text-[11px] ${smtpResult.ok ? "text-rm-jade" : "text-rm-crimson"}`}>
            {smtpResult.msg}
          </p>
        )}
      </div>

      {/* Global Alerts */}
      {error && (
        <div role="alert" className="rounded-md border border-rm-crimson/45 bg-rm-crimson/12 px-3 py-2 text-xs text-rm-crimson-ink flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0 text-rm-crimson" />
          <span>{error}</span>
        </div>
      )}

      {actionSuccess && (
        <div role="status" className="rounded-md border border-rm-jade/45 bg-rm-jade/12 px-3 py-2 text-xs text-rm-jade-ink flex items-center gap-2">
          <Check className="h-4 w-4 shrink-0 text-rm-jade" />
          <span>{actionSuccess}</span>
        </div>
      )}

      {/* Direct Email OTP Info */}
      <div className="rounded-md border border-rm-jade/35 bg-rm-jade/8 px-3.5 py-2.5 flex items-start gap-2 text-xs text-rm-body">
        <Mail className="h-4 w-4 text-rm-jade shrink-0 mt-0.5" />
        <span>
          {isFa
            ? "ورود کاربران با ارسال مستقیم کد ۶ رقمی به ایمیل آن‌ها انجام می‌شود (بدون نیاز به رمز دوم یا تایید دستی ادمین)."
            : "Members sign in with a 6-digit code sent directly to their email (no second password or manual admin approval needed)."}
        </span>
      </div>

      {/* Create New User Form */}
      <form onSubmit={handleCreateUser} className="rounded-md border border-rm-border bg-rm-header p-3.5 space-y-3">
        <div className="flex items-center gap-2 font-semibold text-rm-ink">
          <UserPlus className="h-3.5 w-3.5 text-rm-accent" />
          <span>{isFa ? "ایجاد کاربر جدید" : "Create New User Account"}</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-2.5">
          <input
            type="text"
            value={newUsername}
            onChange={(e) => setNewUsername(e.target.value)}
            placeholder={isFa ? "نام کاربری (حداقل ۳ کاراکتر)" : "Username (e.g. analyst1)"}
            required
            className="rounded border border-rm-border bg-rm-canvas px-2.5 py-1.5 text-xs text-rm-ink placeholder:text-rm-subtle focus:border-rm-accent focus:outline-none"
          />
          <input
            type="email"
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            placeholder={isFa ? "ایمیل کاربر (جهت ارسال کد)" : "User Email (for OTP code)"}
            required
            className="rounded border border-rm-border bg-rm-canvas px-2.5 py-1.5 text-xs text-rm-ink placeholder:text-rm-subtle focus:border-rm-accent focus:outline-none"
          />
          <input
            type="text"
            value={newDisplayName}
            onChange={(e) => setNewDisplayName(e.target.value)}
            placeholder={isFa ? "نام نمایشی (اختیاری)" : "Display Name"}
            className="rounded border border-rm-border bg-rm-canvas px-2.5 py-1.5 text-xs text-rm-ink placeholder:text-rm-subtle focus:border-rm-accent focus:outline-none"
          />
          <input
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder={isFa ? "رمز عبور (حداقل ۸ کاراکتر)" : "Password (min 8 chars)"}
            required
            className="rounded border border-rm-border bg-rm-canvas px-2.5 py-1.5 text-xs text-rm-ink placeholder:text-rm-subtle focus:border-rm-accent focus:outline-none"
          />
          <select
            value={newRole}
            onChange={(e) => setNewRole(e.target.value as "member" | "admin")}
            className="rounded border border-rm-border bg-rm-canvas px-2.5 py-1.5 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
          >
            <option value="member">{isFa ? "عضو معمولی (Member)" : "Member"}</option>
            <option value="admin">{isFa ? "مدیر (Admin)" : "Administrator"}</option>
          </select>
        </div>

        <button
          type="submit"
          disabled={creatingUser}
          className="inline-flex items-center gap-1.5 rounded-md bg-rm-accent px-3.5 py-1.5 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-60 transition-colors"
        >
          {creatingUser ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserPlus className="h-3.5 w-3.5" />}
          <span>{isFa ? "ایجاد حساب کاربری" : "Create Account"}</span>
        </button>
      </form>

      {/* Users Table */}
      <div className="rounded-md border border-rm-border bg-rm-header overflow-hidden">
        <div className="px-3.5 py-2.5 border-b border-rm-border flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-rm-ink">
            <Users className="h-3.5 w-3.5 text-rm-accent" />
            <span>{isFa ? "کاربران تعریف‌شده" : "Managed User Accounts"}</span>
          </div>
          <span className="text-[11px] text-rm-subtle font-mono">
            {users.length} {isFa ? "کاربر" : "users"}
          </span>
        </div>

        {loading ? (
          <div className="p-6 flex items-center justify-center gap-2 text-rm-subtle">
            <Loader2 className="h-4 w-4 animate-spin text-rm-accent" />
            <span>{isFa ? "در حال دریافت کاربران..." : "Loading users..."}</span>
          </div>
        ) : users.length === 0 ? (
          <div className="p-6 text-center text-rm-subtle">
            {isFa
              ? "هنوز هیچ حساب کاربری ایجاد نشده است. کاربر جدید را از فرم بالا تعریف کنید."
              : "No user accounts created yet. Add a user using the form above."}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table dir="ltr" className="w-full text-left text-[11.5px] font-mono tabular-nums border-collapse">
              <thead>
                <tr className="border-b border-rm-border bg-rm-surface text-[10px] font-sans text-rm-subtle">
                  <th className="py-2 px-3">{isFa ? "نام کاربری" : "Username"}</th>
                  <th className="py-2 px-3">{isFa ? "ایمیل" : "Email"}</th>
                  <th className="py-2 px-3">{isFa ? "نقش" : "Role"}</th>
                  <th className="py-2 px-3">{isFa ? "وضعیت" : "Status"}</th>
                  <th className="py-2 px-3">{isFa ? "آخرین ورود" : "Last Login"}</th>
                  <th className="py-2 px-3 text-right">{isFa ? "عملیات" : "Actions"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rm-border/70">
                {users.map((u) => (
                  <React.Fragment key={u.userId}>
                    <tr className="hover:bg-rm-elevated/40">
                      <td className="py-2 px-3 font-sans font-medium text-rm-ink">
                        <div>{u.username}</div>
                        {u.displayName && u.displayName !== u.username && (
                          <div className="text-[10px] text-rm-subtle">{u.displayName}</div>
                        )}
                      </td>
                      <td className="py-2 px-3 text-rm-muted font-mono text-[11px]">{u.email}</td>
                      <td className="py-2 px-3 font-sans">
                        <select
                          value={u.role}
                          onChange={(e) => void handleChangeRole(u, e.target.value as AuthRole)}
                          className="rounded border border-rm-border bg-rm-canvas px-1.5 py-0.5 text-[10.5px] font-semibold text-rm-ink"
                        >
                          <option value="member">MEMBER</option>
                          <option value="admin">ADMIN</option>
                        </select>
                      </td>
                      <td className="py-2 px-3 font-sans">
                        {u.active ? (
                          <span className="text-rm-jade">Active</span>
                        ) : (
                          <span className="text-rm-amber">Paused</span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-rm-subtle text-[10.5px]">
                        {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleDateString() : "Never"}
                      </td>
                      <td className="py-2 px-3 text-right whitespace-nowrap space-x-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            if (editUserId === u.userId) {
                              setEditUserId(null);
                            } else {
                              setEditUserId(u.userId);
                              setEditEmail(u.email);
                              setEditDisplayName(u.displayName);
                              setResetPassUserId(null);
                            }
                          }}
                          aria-label="Edit user profile"
                          className="inline-flex items-center gap-1 rounded border border-rm-border bg-rm-surface px-2 py-1 text-[10.5px] font-sans text-rm-ink hover:border-rm-accent"
                        >
                          <Pencil className="h-3 w-3" />
                          <span>Edit</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleToggleUser(u)}
                          aria-label="Toggle user status"
                          className="inline-flex items-center gap-1 rounded border border-rm-border bg-rm-surface px-2 py-1 text-[10.5px] font-sans text-rm-ink hover:border-rm-accent"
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
                              className="rounded border border-rm-accent bg-rm-canvas px-1.5 py-0.5 text-[10px] text-rm-ink w-20"
                            />
                            <button
                              type="button"
                              onClick={() => void handleSaveResetPassword(u.userId)}
                              className="rounded bg-rm-accent px-1.5 py-0.5 text-[10px] font-sans text-rm-accent-contrast font-bold"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setResetPassUserId(null)}
                              className="text-rm-subtle text-[10px]"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setResetPassUserId(u.userId);
                              setEditUserId(null);
                            }}
                            aria-label="Reset password"
                            className="inline-flex items-center gap-1 rounded border border-rm-border bg-rm-surface px-2 py-1 text-[10.5px] font-sans text-rm-ink hover:border-rm-accent"
                          >
                            <KeyRound className="h-3 w-3" />
                            <span>Reset</span>
                          </button>
                        )}

                        {confirmDeleteId === u.userId ? (
                          <button
                            type="button"
                            onClick={() => void handleDeleteUser(u.userId)}
                            className="inline-flex items-center gap-1 rounded border border-rm-crimson bg-rm-crimson/20 px-2 py-1 text-[10.5px] font-sans text-rm-crimson-ink"
                          >
                            Confirm
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(u.userId)}
                            aria-label={`Delete ${u.username}`}
                            className="inline-flex items-center gap-1 rounded border border-rm-border bg-rm-surface px-2 py-1 text-[10.5px] font-sans text-rm-crimson-ink hover:border-rm-crimson"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </td>
                    </tr>

                    {editUserId === u.userId && (
                      <tr className="bg-rm-surface/80">
                        <td colSpan={6} className="px-3 py-2 font-sans">
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={editDisplayName}
                              onChange={(e) => setEditDisplayName(e.target.value)}
                              placeholder="Display Name"
                              className="rounded border border-rm-border bg-rm-canvas px-2 py-1 text-xs text-rm-ink w-36"
                            />
                            <input
                              type="email"
                              value={editEmail}
                              onChange={(e) => setEditEmail(e.target.value)}
                              placeholder="user@domain.com"
                              className="rounded border border-rm-border bg-rm-canvas px-2 py-1 text-xs font-mono text-rm-ink w-52"
                            />
                            <button
                              type="button"
                              onClick={() => void handleSaveProfile(u)}
                              className="rounded bg-rm-accent px-2.5 py-1 text-xs font-semibold text-rm-accent-contrast"
                            >
                              {isFa ? "ذخیره" : "Save"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditUserId(null)}
                              className="rounded border border-rm-border px-2 py-1 text-xs text-rm-subtle"
                            >
                              {isFa ? "انصراف" : "Cancel"}
                            </button>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
