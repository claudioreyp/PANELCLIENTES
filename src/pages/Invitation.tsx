import { CheckCircle2, KeyRound, LoaderCircle, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { api, publicApi } from "../lib/api";
import { useAuth } from "../lib/auth";
import { persistInvitationScope } from "../lib/invitation";
import { supabase } from "../lib/supabase";

type AcceptedInvitation = {
  status: "accepted";
  business_id: number;
  branch_id: number | null;
  role: string;
};

export function InvitationPage() {
  const [params] = useSearchParams();
  const [staffToken] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get("staff_token") || "");
  if (staffToken) return <StaffConfirmation token={staffToken} />;
  if (params.get("token")) return <LegacyInvitation />;
  if (params.get("personal") === "1") return <StaffConfirmation token="" />;
  return <Navigate to="/login" replace />;
}

function StaffConfirmation({ token }: { token: string }) {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [existing, setExisting] = useState(false);
  const [businessId, setBusinessId] = useState<number>();
  const pending = useRef(false);
  useEffect(() => {
    if (token) window.history.replaceState(window.history.state, "", window.location.pathname);
  }, [token]);

  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setBusy(true); setError("");
    try {
      const response = await publicApi<{ status: string; existing_account?: boolean; business_id: number; email: string }>("/staff-invitations/confirm", {
        method: "POST", credentials: "omit", cache: "no-store",
        body: JSON.stringify(token ? { token } : { email: email.trim().toLowerCase(), code }),
      });
      if (response.status !== "confirmed") throw new Error("No se pudo confirmar el correo.");
      setEmail(response.email || email); setBusinessId(response.business_id);
      setExisting(Boolean(response.existing_account)); setConfirmed(true); setCode("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "No se pudo confirmar tu correo. Vuelve a intentarlo."); }
    finally { pending.current = false; setBusy(false); }
  }

  async function switchAccount() {
    setBusy(true); setError("");
    try {
      await signOut("local");
      navigate("/login?metodo=correo", { replace: true, state: { email, businessId } });
    } catch {
      setError("No se pudo cerrar la sesión actual. Vuelve a intentarlo.");
    } finally { setBusy(false); }
  }

  return <main className="invite-page"><section className="invite-card">
    <img src="/brand/escalar-wordmark-v1.png" alt="Escalar AI POS" width={162} height={54} />
    <h1>{confirmed ? "Correo confirmado" : "Confirma tu correo"}</h1>
    {confirmed ? <><p>{existing ? "Ya puedes entrar con tu contraseña habitual." : "Ya puedes entrar con la contraseña que te dio el encargado."}</p>
      {user ? <>
        <p>Hay una sesión abierta en este dispositivo.</p>
        {error && <p role="alert" className="form-error">{error}</p>}
        <button className="button button-primary button-large" disabled={busy} onClick={() => void switchAccount()}>Cerrar sesión e ingresar con mi correo</button>
      </> : <Link className="button button-primary button-large" to="/login?metodo=correo" state={{ email, businessId }}>Iniciar sesión</Link>}</>
      : <form className="form-stack" onSubmit={confirm}>
        {token ? <p>Confirma que este correo es tuyo para activar tu acceso al restaurante.</p> : <>
          <p>Ingresa el correo y el código de seis dígitos de tu invitación a Escalar AI POS.</p>
          <label>Correo electrónico<input type="email" required autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} /></label>
          <label>Código de confirmación<input inputMode="numeric" pattern="[0-9]{6}" autoComplete="one-time-code" maxLength={6} required value={code} onChange={event => setCode(event.target.value.replace(/\D/g, ""))} /></label>
        </>}
        {error && <p role="alert" className="form-error">{error}</p>}
        <button className="button button-primary button-large" disabled={busy || (!token && (!email.trim() || code.length !== 6))}>{busy ? "Confirmando..." : "Confirmar correo"}</button>
      </form>}
  </section></main>;
}

function LegacyInvitation() {
  const [params] = useSearchParams();
  const token = params.get("token") || "";
  const { user, loading: authLoading } = useAuth();
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accepted, setAccepted] = useState<AcceptedInvitation | null>(null);
  const verified = useRef<{ token: string; userId: string; invitation: AcceptedInvitation } | null>(null);

  async function accept(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!token) return setError("El enlace no contiene una invitación válida.");
    if (password.length < 8) return setError("La contraseña debe tener al menos 8 caracteres.");
    if (password !== confirmPassword) return setError("Las contraseñas no coinciden.");
    if (!user) return setError("La sesión de invitación expiró. Solicita una invitación nueva.");
    setSubmitting(true);
    try {
      if (!supabase) throw new Error("No se pudo verificar la sesión. Abre otra vez la invitación.");
      // Confirm the invitation belongs to this identity before setting its password.
      if (verified.current?.userId !== user.id || verified.current.token !== token) {
        const invitation = await api<AcceptedInvitation>("/invitations/accept", {
          method: "POST", body: JSON.stringify({ token }),
        });
        verified.current = { token, userId: user.id, invitation };
      }
      const identity = await supabase.auth.getUser();
      if (identity.error || identity.data.user?.id !== user.id) throw new Error("La sesión cambió. Vuelve a abrir la invitación.");
      const { error: passwordError } = await supabase.auth.updateUser({ password });
      if (passwordError) throw passwordError;
      const result = verified.current.invitation;
      persistInvitationScope(sessionStorage, result);
      setAccepted(result);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo aceptar la invitación.");
    } finally {
      setSubmitting(false);
    }
  }

  if (authLoading) {
    return <main className="invite-page"><section className="invite-card invite-loading"><LoaderCircle className="spin" /><p>Validando tu invitación...</p></section></main>;
  }

  if (accepted) {
    return (
      <main className="invite-page">
        <section className="invite-card invite-success">
          <CheckCircle2 />
          <span className="eyebrow">Acceso habilitado</span>
          <h1>Ya eres parte del equipo.</h1>
          <p>Tu cuenta quedó vinculada con el rol <strong>{accepted.role}</strong>. Desde ahora usarás esta contraseña para entrar al POS.</p>
          <Link className="button button-primary button-large" to="/">Entrar al restaurante</Link>
        </section>
      </main>
    );
  }

  return (
    <main className="invite-page">
      <section className="invite-card">
        <div className="invite-icon"><ShieldCheck /></div>
        <span className="eyebrow">Invitación segura</span>
        <h1>Activa tu acceso a Escalar AI POS.</h1>
        <p>Confirma tu cuenta y crea una contraseña. Al terminar entrarás directamente al restaurante que el administrador preparó para ti.</p>
        {!token && <div className="form-error">Este enlace está incompleto. Pide al administrador que genere una invitación nueva.</div>}
        {!user && <div className="form-error">No encontramos una sesión válida de Supabase. Vuelve a abrir el enlace original del correo.</div>}
        <form className="form-stack" onSubmit={accept}>
          <label>Nueva contraseña<input type="password" minLength={8} autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} required /></label>
          <label>Repetir contraseña<input type="password" minLength={8} autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} required /></label>
          {error && <div className="form-error">{error}</div>}
          <button className="button button-primary button-large" disabled={submitting || !token || !user}>
            {submitting ? <><LoaderCircle className="spin" /> Activando...</> : <><KeyRound /> Activar mi cuenta</>}
          </button>
        </form>
        <small>Esta contraseña de empleado la defines tú y no se muestra al administrador.</small>
      </section>
    </main>
  );
}
