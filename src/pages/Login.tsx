import { useState, type FormEvent } from "react";
import { ArrowRight, LockKeyhole, Sparkles } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";

export function LoginPage({ deviceLinked = false }: { deviceLinked?: boolean }) {
  const { signIn, signInDev, canUseDevMode } = useAuth();
  const navigate = useNavigate();
  const state = useLocation().state;
  const previousEmail: unknown = state?.email;
  const [email, setEmail] = useState(typeof previousEmail === "string" ? previousEmail : "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const businessId: unknown = state?.businessId;
      if (typeof previousEmail === "string" && previousEmail.trim().toLowerCase() === email.trim().toLowerCase()
        && typeof businessId === "number" && Number.isSafeInteger(businessId) && businessId > 0) {
        await signIn(email, password, businessId);
      } else {
        await signIn(email, password);
      }
      navigate("/", { replace: true });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo iniciar sesión");
    } finally {
      setLoading(false);
    }
  }

  function enterDevMode() {
    signInDev();
    navigate("/", { replace: true });
  }

  return (
    <main className="login-page">
      <section className="login-story">
        <div className="login-brand"><img src="/brand/escalar-wordmark-v1.png" alt="Escalar AI POS" width={240} height={80} /></div>
        <div className="login-copy">
          <span className="eyebrow light"><Sparkles size={14} /> Operación conectada</span>
          <h1>Del pedido a cocina, sin perder el ritmo.</h1>
          <p>Mesas, comandas, stock, caja, reservas y delivery en una sola operación diseñada para restaurantes peruanos.</p>
        </div>
        <div className="login-signal"><span /><div><strong>Sistema listo para operar</strong><small>Datos aislados por negocio y sucursal</small></div></div>
      </section>
      <section className="login-panel">
        <form onSubmit={submit} className="login-form">
          <span className="eyebrow">Acceso de equipo</span>
          <h2>Bienvenido de vuelta</h2>
          <p>Ingresa con tu correo electrónico y contraseña.</p>
          <label>Correo electrónico<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="usuario@restaurante.pe" required autoComplete="username" /></label>
          <label>Contraseña<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} required autoComplete="current-password" /></label>
          {error && <div className="form-error">{error}</div>}
          <button className="button button-primary button-large" disabled={loading}>{loading ? "Ingresando..." : "Entrar"}<ArrowRight /></button>
          <Link className="password-recovery-link login-recovery-link" to="/recuperar-contrasena" state={{ email }}>¿Olvidaste tu contraseña?</Link>
          {deviceLinked && <Link className="password-recovery-link" to="/acceso-pin">Volver al acceso por PIN</Link>}
          {canUseDevMode && <button type="button" className="button button-ghost" onClick={enterDevMode}><LockKeyhole /> Entrar al entorno local</button>}
          <small className="security-note">Tu contraseña se valida de forma segura con Supabase Auth y no se guarda en el POS.</small>
        </form>
      </section>
    </main>
  );
}
