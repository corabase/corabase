
import React, { useEffect, useRef, useState } from "react";
import {
    Alert,
    Avatar,
    Button,
    Card,
    Chip,
    CircularProgress,
    cls,
    Container,
    IconButton,
    LoadingButton,
    Tab,
    Tabs,
    TextField,
    Trash2Icon,
    Typography
} from "@corabase/ui";
import { useAuthController, useTranslation } from "../hooks";
import { ConfirmationDialog } from "./ConfirmationDialog";
import { emailChangeErrorMessage, reauthenticationNeeded } from "./email-change-message";

interface SessionInfo {
    id: string;
    userAgent?: string;
    ipAddress?: string;
    createdAt: string;
    isCurrentSession?: boolean;
}

interface ExtendedAuthController {
    user: { displayName?: string | null; photoURL?: string | null; email?: string | null; pendingEmail?: string | null; providerId?: string } | null;
    updateProfile?: (displayName: string, photoURL?: string) => Promise<void>;
    changePassword?: (oldPassword: string, newPassword: string) => Promise<void>;
    changeEmail?: (newEmail: string, options?: { password?: string }) => Promise<{ pendingEmail: string; expiresAt: string }>;
    fetchSessions?: () => Promise<SessionInfo[]>;
    revokeSession?: (id: string) => Promise<void>;
    revokeAllSessions?: () => Promise<void>;
    signOut: () => Promise<void>;
}

type ActiveTab = "profile" | "security" | "sessions";

function isUrl(text: string): boolean {
    try {
        return Boolean(new URL(text));
    } catch {
        return false;
    }
}

export function UserSettingsView() {
    const authController = useAuthController() as ExtendedAuthController;
    const user = authController.user;
    const { t } = useTranslation();

    const hasPasswordChange = !!authController.changePassword;
    const [activeTab, setActiveTab] = useState<ActiveTab>("profile");

    // Profile state
    const [displayName, setDisplayName] = useState(user?.displayName || "");
    const [photoURL, setPhotoURL] = useState(user?.photoURL || "");
    const [savingProfile, setSavingProfile] = useState(false);
    const [profileError, setProfileError] = useState<string | null>(null);
    const [profileSaved, setProfileSaved] = useState(false);

    // Email change state. The address waiting for its link, as the server last
    // said — on load from the user, then from the request just made.
    const [newEmail, setNewEmail] = useState(user?.email || "");
    const [pendingEmail, setPendingEmail] = useState<string | null>(user?.pendingEmail ?? null);
    const [changingEmail, setChangingEmail] = useState(false);
    const [emailError, setEmailError] = useState<string | null>(null);
    const [emailPassword, setEmailPassword] = useState("");
    // What the server asked for first. Someone who signed in through a
    // provider may have a password too, and only the server knows.
    const [emailNeeds, setEmailNeeds] = useState<"password" | "recent_sign_in" | undefined>();
    const asksEmailPassword = user?.providerId === "password" || emailNeeds === "password";

    // Password change state
    const [currentPassword, setCurrentPassword] = useState("");
    const [newPassword, setNewPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [changingPassword, setChangingPassword] = useState(false);
    const [passwordError, setPasswordError] = useState<string | null>(null);
    const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);

    // Sessions state
    const [sessions, setSessions] = useState<SessionInfo[]>([]);
    const [loadingSessions, setLoadingSessions] = useState(false);
    const [sessionsError, setSessionsError] = useState<string | null>(null);
    // Every session whose revoke is in flight: each row's button is its own,
    // so a second revoke can start before the first has finished.
    const [revokingSessionIds, setRevokingSessionIds] = useState<ReadonlySet<string>>(new Set());
    const [revokingAll, setRevokingAll] = useState(false);
    const [confirmRevokeAll, setConfirmRevokeAll] = useState(false);

    // Each field follows its own value on the account, and nothing else: a tab
    // opened and left again, or a renewed session, must not take what is typed.
    useEffect(() => setDisplayName(user?.displayName || ""), [user?.displayName]);
    useEffect(() => setPhotoURL(user?.photoURL || ""), [user?.photoURL]);
    useEffect(() => setNewEmail(user?.email || ""), [user?.email]);
    useEffect(() => setPendingEmail(user?.pendingEmail ?? null), [user?.pendingEmail]);

    useEffect(() => {
        if (activeTab === "sessions") {
            loadSessions();
        }
    }, [activeTab, user]);

    const handleSaveProfile = async () => {
        setProfileError(null);
        setProfileSaved(false);
        // The server refuses it too, in its own words.
        if (photoURL && !isUrl(photoURL)) {
            setProfileError(t("validation_url", { field: t("photo_url") }));
            return;
        }
        setSavingProfile(true);
        try {
            if (authController.updateProfile) {
                // Omitted when there is none and there was none, which every
                // server accepts; empty removes the photo there was.
                await authController.updateProfile(displayName, photoURL || (user?.photoURL ? "" : undefined));
                setProfileSaved(true);
            } else {
                throw new Error("updateProfile not implemented in this auth controller.");
            }
        } catch (e: unknown) {
            setProfileError(e instanceof Error ? e.message : String(e));
        } finally {
            setSavingProfile(false);
        }
    };

    const handleChangeEmail = async () => {
        if (!authController.changeEmail) return;
        setChangingEmail(true);
        setEmailError(null);
        try {
            const { pendingEmail: waiting } = await authController.changeEmail(newEmail.trim(), { password: emailPassword || undefined });
            setPendingEmail(waiting);
            setEmailPassword("");
            setEmailNeeds(undefined);
        } catch (e: unknown) {
            setEmailNeeds(previous => reauthenticationNeeded(e) ?? previous);
            setEmailError(emailChangeErrorMessage(e, t));
        } finally {
            setChangingEmail(false);
        }
    };

    const handleChangePassword = async () => {
        setPasswordError(null);
        setPasswordSuccess(null);

        // Validate
        if (newPassword.length < 8) {
            setPasswordError(t("password_too_short"));
            return;
        }
        if (newPassword !== confirmPassword) {
            setPasswordError(t("passwords_dont_match"));
            return;
        }

        setChangingPassword(true);
        try {
            if (authController.changePassword) {
                await authController.changePassword(currentPassword, newPassword);
                setPasswordSuccess(t("password_changed"));
                setCurrentPassword("");
                setNewPassword("");
                setConfirmPassword("");
                // The backend ends every other session and hands this device a
                // fresh one, which the controller adopts: nothing to sign out.
            }
        } catch (e: unknown) {
            setPasswordError(e instanceof Error ? e.message : String(e));
        } finally {
            setChangingPassword(false);
        }
    };

    const loadSessions = async () => {
        setLoadingSessions(true);
        setSessionsError(null);
        try {
            if (authController.fetchSessions) {
                const fetchedSessions = await authController.fetchSessions();
                const sortedSessions = (fetchedSessions || []).sort((a: SessionInfo, b: SessionInfo) =>
                    new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
                );
                setSessions(sortedSessions);
            } else {
                throw new Error("fetchSessions not implemented in this auth controller.");
            }
        } catch (e: unknown) {
            setSessionsError(e instanceof Error ? e.message : String(e));
        } finally {
            setLoadingSessions(false);
        }
    };

    const handleRevokeSession = async (id: string, isCurrentSession?: boolean) => {
        setRevokingSessionIds(previous => new Set(previous).add(id));
        try {
            if (authController.revokeSession) {
                await authController.revokeSession(id);
                // From the list as it is now, not as it was when this revoke
                // started: another one may have removed its row meanwhile.
                setSessions(previous => previous.filter(s => s.id !== id));
                if (isCurrentSession) {
                    await authController.signOut();
                }
            } else {
                throw new Error("revokeSession not implemented in this auth controller.");
            }
        } catch (e: unknown) {
            setSessionsError(e instanceof Error ? e.message : String(e));
        } finally {
            setRevokingSessionIds(previous => {
                const next = new Set(previous);
                next.delete(id);
                return next;
            });
        }
    };

    const handleRevokeAll = async () => {
        setRevokingAll(true);
        try {
            if (authController.revokeAllSessions) {
                await authController.revokeAllSessions();
            } else {
                throw new Error("revokeAllSessions not implemented in this auth controller.");
            }
        } catch (e: unknown) {
            setSessionsError(e instanceof Error ? e.message : String(e));
        } finally {
            setRevokingAll(false);
        }
    };

    if (!user) return null;

    return (
        // The same container as every other page in the panel (home, saved
        // apps, collections): 6xl, the kit's side padding. It was a 4xl column
        // with its own 48px padding, so its title sat inside everyone else's.
        <Container maxWidth="6xl" className="flex-grow w-full py-6">
            <Typography variant="h5" className="mb-5 font-semibold tracking-tight">{t("account_settings")}</Typography>

            <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as ActiveTab)} className="mb-6">
                <Tab value="profile">{t("profile")}</Tab>
                {hasPasswordChange && <Tab value="security">{t("security")}</Tab>}
                <Tab value="sessions">{t("sessions")}</Tab>
            </Tabs>

            {activeTab === "profile" && (
                <div className="flex flex-col gap-5 max-w-xl">
                    <div className="flex items-center gap-4 mb-1">
                        <Avatar src={photoURL || undefined} className="w-16 h-16 text-xl">
                            {displayName ? Array.from(displayName)[0].toUpperCase() : (user.email ? Array.from(user.email)[0].toUpperCase() : "A")}
                        </Avatar>
                        <div className="min-w-0">
                            {displayName && <Typography variant="subtitle1" className="font-medium truncate">{displayName}</Typography>}
                            {user.email && <Typography variant="caption" color="secondary" className="truncate block">{user.email}</Typography>}
                        </div>
                    </div>
                    <TextField
                        label={t("display_name")}
                        value={displayName}
                        onChange={(e) => {
                            setDisplayName(e.target.value);
                            setProfileSaved(false);
                        }}
                    />
                    <TextField
                        label={t("photo_url")}
                        value={photoURL}
                        onChange={(e) => {
                            setPhotoURL(e.target.value);
                            setProfileSaved(false);
                        }}
                    />
                    {profileError && <Typography color="error">{profileError}</Typography>}
                    {profileSaved && <Alert color="success">{t("saved_correctly")}</Alert>}
                    <div className="mt-2">
                        <Button variant="filled" color="primary" onClick={handleSaveProfile} disabled={savingProfile}>
                            {savingProfile ? t("saving") : t("save_profile")}
                        </Button>
                    </div>

                    {authController.changeEmail && (
                        <div className="flex flex-col gap-4 mt-10">
                            <div>
                                <Typography variant="h6" className="mb-1">{t("email_address")}</Typography>
                                <Typography variant="body2" color="secondary">{t("email_change_description")}</Typography>
                            </div>
                            <TextField
                                label={t("email_address")}
                                type="email"
                                autoComplete="email"
                                value={newEmail}
                                onChange={(e) => {
                                    setNewEmail(e.target.value);
                                    setEmailError(null);
                                }}
                            />
                            {asksEmailPassword && (
                                <TextField
                                    label={t("current_password")}
                                    type="password"
                                    autoComplete="current-password"
                                    value={emailPassword}
                                    onChange={(e) => {
                                        setEmailPassword(e.target.value);
                                        setEmailError(null);
                                    }}
                                />
                            )}
                            {pendingEmail && (
                                <Alert color="info">
                                    {t("email_change_pending", { email: pendingEmail })}
                                </Alert>
                            )}
                            {emailError && <Typography color="error">{emailError}</Typography>}
                            <div className="flex gap-2">
                                {emailNeeds === "recent_sign_in" && (
                                    <Button variant="outlined" onClick={() => authController.signOut()}>
                                        {t("auth_mfa_sign_in_again")}
                                    </Button>
                                )}
                                <LoadingButton
                                    variant="filled"
                                    onClick={handleChangeEmail}
                                    loading={changingEmail}
                                    disabled={changingEmail || !newEmail.trim() || (asksEmailPassword && !emailPassword) || newEmail.trim().toLowerCase() === (user.email ?? "").toLowerCase()}
                                >
                                    {t("email_change_button")}
                                </LoadingButton>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {activeTab === "security" && hasPasswordChange && (
                <div className="flex flex-col gap-6 max-w-xl">
                    <Typography variant="h6" className="mb-2">{t("change_password")}</Typography>

                    <TextField
                        label={t("current_password")}
                        type="password"
                        value={currentPassword}
                        onChange={(e) => setCurrentPassword(e.target.value)}
                        autoComplete="current-password"
                    />
                    <TextField
                        label={t("new_password")}
                        type="password"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        autoComplete="new-password"
                    />
                    <TextField
                        label={t("confirm_password")}
                        type="password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        autoComplete="new-password"
                    />

                    {passwordError && (
                        <Typography color="error">{passwordError}</Typography>
                    )}
                    {passwordSuccess && (
                        <Alert color="success">{passwordSuccess}</Alert>
                    )}

                    <div className="mt-4">
                        <Button
                            variant="filled"
                            onClick={handleChangePassword}
                            disabled={changingPassword || !currentPassword || !newPassword || !confirmPassword}
                        >
                            {changingPassword ? t("changing_password") : t("change_password")}
                        </Button>
                    </div>
                </div>
            )}


            {activeTab === "sessions" && (
                <div className="flex flex-col gap-4 max-w-3xl">
                    {loadingSessions ? (
                        <div className="flex justify-center p-8"><CircularProgress/></div>
                    ) : sessionsError ? (
                        <Typography color="error">{sessionsError}</Typography>
                    ) : sessions.length === 0 ? (
                        <Typography>{t("no_active_sessions")}</Typography>
                    ) : (
                        <div className="flex flex-col gap-4">
                            <div className="flex justify-end mb-2">
                                <Button
                                    variant="text"
                                    color="error"
                                    onClick={() => setConfirmRevokeAll(true)}
                                    disabled={revokingAll}
                                >
                                    {revokingAll ? t("revoking") : t("revoke_all_sessions")}
                                </Button>
                            </div>
                            {sessions.map(session => (
                                <Card key={session.id} className="flex justify-between items-center p-4">
                                    <div className="flex flex-col">
                                        <div className="flex items-center gap-2 mb-1">
                                            <Typography variant="body1">
                                                {session.userAgent || t("unknown_device")}
                                            </Typography>
                                            {session.isCurrentSession && (
                                                <Chip colorScheme="blue" size="small" className="shrink-0">
                                                    {t("current")}
                                                </Chip>
                                            )}
                                        </div>
                                        <Typography variant="caption" color="secondary">
                                            {t("session_details", {
                                                ip: session.ipAddress || t("unknown_address"),
                                                created: new Date(session.createdAt).toLocaleString()
                                            })}
                                        </Typography>
                                    </div>
                                    <div className="ml-4">
                                        {revokingSessionIds.has(session.id) ? (
                                            <CircularProgress size="small"/>
                                        ) : (
                                            <IconButton onClick={() => handleRevokeSession(session.id, session.isCurrentSession)} aria-label={t("revoke_session")}>
                                                <Trash2Icon/>
                                            </IconButton>
                                        )}
                                    </div>
                                </Card>
                            ))}
                        </div>
                    )}
                </div>
            )}
            <ConfirmationDialog
                open={confirmRevokeAll}
                onAccept={() => {
                    setConfirmRevokeAll(false);
                    void handleRevokeAll();
                }}
                acceptLabel={t("revoke_all_sessions")}
                onCancel={() => setConfirmRevokeAll(false)}
                title={t("revoke_all_sessions_title")}
                body={t("revoke_all_sessions_body")}
            />
        </Container>
    );
}
