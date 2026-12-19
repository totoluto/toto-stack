import {UserAuthState, UserStatusType} from "toto-stack/shared";
import {LoginForm} from "@client/components/auth/LoginForm";
import {useUser} from "toto-stack/client";
import {useState} from "react";
import {SetupForm} from "@client/components/auth/SetupForm";
import {TOTPSetupForm} from "@client/components/auth/TOTPSetupForm";
import {TOTPLoginForm} from "@client/components/auth/TOTPLoginForm";
import '@client/styles/login.css';

type AuthResponse = UserStatusType & {qrCode?: string; key?: string};

export function AuthComponent() {
    const {setUser, authStage, setAuthStage} = useUser();
    const [qrCode, setQrCode] = useState<string>("");
    const [key, setKey] = useState<string>("");

    function handleSuccess(userStatus: AuthResponse) {
        if (userStatus.user) {
            setUser(userStatus.user);
        }

        // Setup and the enrollment an owner/admin must finish both come with a fresh secret.
        if (userStatus.qrCode && userStatus.key) {
            setQrCode(userStatus.qrCode);
            setKey(userStatus.key);
        }

        setAuthStage(userStatus.authState);
    }

    switch (authStage) {
        case UserAuthState.LOGIN:
            return <LoginForm<AuthResponse> onSuccess={handleSuccess} />;
        case UserAuthState.SETUP:
            return <SetupForm<AuthResponse> onSuccess={handleSuccess} />;
        case UserAuthState.SETUP_VERIFY:
            return (
                <TOTPSetupForm<AuthResponse>
                    qrCode={qrCode}
                    manualKey={key}
                    endpoint="/api/auth/setup/verify"
                    pendingState={UserAuthState.SETUP_VERIFY}
                    onSuccess={handleSuccess}
                />
            );
        case UserAuthState.MFA_SETUP:
            return (
                <TOTPSetupForm<AuthResponse>
                    qrCode={qrCode}
                    manualKey={key}
                    endpoint="/api/auth/login/enroll"
                    pendingState={UserAuthState.MFA_SETUP}
                    description="Owner and admin accounts need two-factor authentication. Scan the QR code with an authenticator app, or enter the key manually, then type the 6-digit code to finish signing in."
                    onSuccess={handleSuccess}
                />
            );
        case UserAuthState.OTP:
            return <TOTPLoginForm<AuthResponse> onSuccess={handleSuccess} />;
        default:
            return null;
    }
}
