import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { createPasswordRecovery, PasswordRecoveryError, recoveryPasswordHelp, recoveryPasswordIssue } from "../lib/password-recovery";

type Step = "email" | "code" | "password" | "success";
type Action = "send" | "resend" | "verify" | "save";
type Recovery = ReturnType<typeof createPasswordRecovery>;

const titles: Record<Step, string> = {
  email: "Recupera tu contraseña",
  code: "Verifica tu correo",
  password: "Crea una contraseña nueva",
  success: "Contraseña actualizada",
};

const errors: Record<Action, string> = {
  send: "No pudimos solicitar el código. Inténtalo nuevamente.",
  resend: "No pudimos solicitar otro código. Inténtalo nuevamente.",
  verify: "No pudimos verificar el código. Revisa que esté bien escrito o solicita uno nuevo.",
  save: "No pudimos confirmar el cambio. Intenta iniciar sesión con la nueva contraseña antes de volver a solicitar un código.",
};

function disposeRecovery(recovery: Recovery | null) {
  if (recovery) void recovery.dispose().catch(() => undefined);
}

export function PasswordRecoveryPage() {
  const previousEmail: unknown = useLocation().state?.email;
  const [email, setEmail] = useState(typeof previousEmail === "string" ? previousEmail : "");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [step, setStep] = useState<Step>("email");
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const recovery = useRef<Recovery | null>(null);
  const active = useRef(false);
  const pending = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      disposeRecovery(recovery.current);
      recovery.current = null;
    };
  }, []);

  useEffect(() => {
    heading.current?.focus();
  }, [step]);

  function restart() {
    disposeRecovery(recovery.current);
    recovery.current = null;
    setCode("");
    setPassword("");
    setConfirmation("");
    setNotice(null);
    setError(null);
    setStep("email");
  }

  async function run(action: Action, operation: (flow: Recovery) => Promise<void>, onSuccess: () => void) {
    if (pending.current) return;
    pending.current = true;
    setBusy(action);
    setError(null);
    setNotice(null);
    try {
      const flow = recovery.current ??= createPasswordRecovery();
      await operation(flow);
      if (active.current) onSuccess();
    } catch (caught) {
      if (!active.current) return;
      const recoveryError = caught instanceof PasswordRecoveryError ? caught : null;
      if (recoveryError?.code === "session-expired" || recoveryError?.code === "unconfirmed") restart();
      setError(recoveryError?.message ?? errors[action]);
    } finally {
      pending.current = false;
      if (active.current) setBusy(null);
    }
  }

  function sendCode(action: "send" | "resend") {
    const address = email.trim();
    void run(action, (flow) => flow.requestCode(address), () => {
      setEmail(address);
      setCode("");
      setStep("code");
      if (action === "resend") setNotice("Si el correo está registrado, recibirás un código nuevo.");
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step === "email") sendCode("send");
    if (step === "code") {
      void run("verify", (flow) => flow.verifyCode(email, code), () => {
        setCode("");
        setStep("password");
      });
    }
    if (step === "password") {
      const issue = recoveryPasswordIssue(password) ?? (password === confirmation ? null : "Las contraseñas no coinciden.");
      if (issue) return setError(issue);
      void run("save", (flow) => flow.changePassword(password), () => {
        disposeRecovery(recovery.current);
        recovery.current = null;
        setPassword("");
        setConfirmation("");
        setStep("success");
      });
    }
  }

  return (
    <main className="invite-page password-recovery-page">
      <section className="invite-card password-recovery-card" aria-labelledby="password-recovery-title">
        <img className="password-recovery-brand" src="/brand/escalar-wordmark-v1.png" alt="Escalar AI POS" width={174} height={58} />
        <h1 id="password-recovery-title" ref={heading} tabIndex={-1}>{titles[step]}</h1>
        {step === "email" && <p>Ingresa el correo con el que accedes al POS para solicitar un código.</p>}
        {step === "code" && <p>Si este correo está registrado, recibirás un código en <strong>{email}</strong>. Revisa también la carpeta de correo no deseado.</p>}
        {step === "password" && <p id="recovery-password-help">{recoveryPasswordHelp}</p>}
        {step === "success" && <p>Ya puedes iniciar sesión con tu contraseña nueva.</p>}
        {step !== "success" && <form className="form-stack" onSubmit={submit} aria-busy={busy !== null}>
          {step === "email" && <label>Correo electrónico<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required disabled={busy !== null} /></label>}
          {step === "code" && <label>Código de verificación<input type="text" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 10))} pattern="[0-9]{6,10}" required disabled={busy !== null} /></label>}
          {step === "password" && <>
            <label>Nueva contraseña<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" aria-describedby="recovery-password-help" required disabled={busy !== null} /></label>
            <label>Confirmar contraseña<input type="password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="new-password" required disabled={busy !== null} /></label>
          </>}
          {error && <div className="form-error" role="alert">{error}</div>}
          {notice && <small role="status">{notice}</small>}
          {step === "email" && <button className="button button-primary button-large" disabled={busy !== null}>{busy === "send" ? "Solicitando código…" : "Enviar código"}</button>}
          {step === "email" && <button type="button" className="password-recovery-link" disabled={busy !== null}
            onClick={() => void run("verify", flow => flow.useReceivedCode(email), () => setStep("code"))}>Ya tengo un código</button>}
          {step === "code" && <button className="button button-primary button-large" disabled={busy !== null}>{busy === "verify" ? "Verificando…" : "Verificar código"}</button>}
          {step === "password" && <button className="button button-primary button-large" disabled={busy !== null}>{busy === "save" ? "Guardando…" : "Guardar contraseña"}</button>}
        </form>}
        {(step === "code" || step === "password") && <div className="password-recovery-actions">
          {step === "code" && <button type="button" className="password-recovery-link" disabled={busy !== null} onClick={() => sendCode("resend")}>{busy === "resend" ? "Solicitando código…" : "Reenviar código"}</button>}
          <button type="button" className="password-recovery-link" disabled={busy !== null} onClick={restart}>{step === "code" ? "Cambiar correo" : "Volver a solicitar un código"}</button>
        </div>}
        <Link className={step === "success" ? "button button-primary button-large" : "password-recovery-link"} to="/login?metodo=correo" state={{ email }} replace={step === "success"}>
          Volver a iniciar sesión
        </Link>
      </section>
    </main>
  );
}
