import { Delete } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { DeviceAccessError, deviceRequest, getDeviceSession, rememberDeviceLink, type DeviceSession } from "../lib/device-access";
import { settingsIdempotencyKey } from "../lib/settings";
import "./device-access.css";

function Brand() { return <div className="device-access-brand"><img src="/brand/escalar-wordmark-v1.png" alt="Escalar AI POS" width={162} height={54} /></div>; }

export function ActivateDevicePage() {
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get("token") || "");
  const [branch, setBranch] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [activated, setActivated] = useState(false);
  const [retry, setRetry] = useState(0);
  const key = useRef(settingsIdempotencyKey("activate-device"));
  const submitted = useRef<{ token: string; name: string } | null>(null);
  const pending = useRef(false);
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const lifetime = useRef({ active: true });
  useEffect(() => {
    const current = { active: true }; lifetime.current = current;
    window.history.replaceState(window.history.state, "", window.location.pathname);
    void deviceRequest<{ branch_name: string }>("preview", { token }).then((data) => { if (current.active) { setBranch(data.branch_name); setError(null); } }).catch((cause) => { if (current.active) setError(cause instanceof Error ? cause.message : "No se pudo abrir el enlace"); });
    return () => { current.active = false; };
  }, [token, retry]);
  async function activate() {
    if (pending.current || !name.trim()) return;
    pending.current = true;
    const current = lifetime.current; setBusy(true); setError(null);
    let linked = activated;
    try {
      if (!linked) {
        const body = submitted.current || { token, name: name.trim() }; submitted.current = body;
        await deviceRequest("activate", body, key.current);
        if (!current.active) return;
        linked = true;
        setActivated(true);
        rememberDeviceLink(true);
      }
      if (user) await signOut("local");
      if (current.active) navigate("/acceso-pin", { replace: true });
    } catch (cause) {
      if (current.active) {
        if (!linked && cause instanceof DeviceAccessError && cause.status === 422) {
          submitted.current = null; key.current = settingsIdempotencyKey("activate-device");
        }
        setError(linked ? "El dispositivo ya está vinculado. Vuelve a intentarlo para cerrar la sesión de este navegador y abrir el acceso por PIN."
          : cause instanceof Error ? cause.message : "No se pudo activar. Reintenta.");
      }
    } finally { pending.current = false; if (current.active) setBusy(false); }
  }
  return <main className="device-access"><section className="device-access-card"><Brand /><h1>Activar acceso por PIN</h1>
    <p>{branch ? `Este dispositivo quedará vinculado a ${branch}.` : "Comprobando el enlace de vinculación..."}</p>
    {error && <p role="alert" className="device-access-error">{error}</p>}
    {!branch && error && <button className="button button-secondary" onClick={() => setRetry(retry + 1)}>Reintentar</button>}
    <form onSubmit={(event) => { event.preventDefault(); void activate(); }}>
      <label>Nombre del dispositivo<input autoComplete="off" maxLength={180} value={name} disabled={busy || Boolean(submitted.current)} onChange={(event) => setName(event.target.value)} /></label>
      <p className="device-access-help">Por ejemplo, computadora de caja o tablet de meseros.</p>
      {user && !activated && <p>Al activar el dispositivo, se cerrará tu sesión en este navegador para que el equipo pueda ingresar con su PIN.</p>}
      <button className="button button-primary" disabled={!branch || name.trim().length < 2 || busy}>{busy ? "Activando..." : activated ? "Continuar al acceso por PIN" : error && submitted.current ? "Reintentar activación" : "Activar"}</button>
    </form>
    <Link to="/login?metodo=correo">Iniciar sesión con correo electrónico</Link>
  </section></main>;
}

export function DevicePinPage({ linkedSession }: { linkedSession?: DeviceSession }) {
  const [session, setSession] = useState<DeviceSession | null>(linkedSession || null);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(!linkedSession);
  const [retry, setRetry] = useState(0);
  const pad = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const attempt = useRef<{ pin: string; key: string } | null>(null);
  const lifetime = useRef({ active: true });
  const { signInDevice } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    const current = { active: true };
    lifetime.current = current;
    if (!linkedSession) {
      setLoading(true);
      setError(null);
      void getDeviceSession().then(result => {
        if (current.active) setSession(result);
      }).catch(cause => {
        if (current.active) setError(cause instanceof Error ? cause.message : "No se pudo cargar el acceso.");
      }).finally(() => { if (current.active) setLoading(false); });
    }
    return () => { current.active = false; attempt.current = null; };
  }, [linkedSession, retry]);

  useEffect(() => {
    if (!loading && session?.linked) pad.current?.focus({ preventScroll: true });
  }, [loading, session]);

  async function login(value: string) {
    if (pending.current || !session?.linked || !/^\d{4}$/.test(value)) return;
    const current = lifetime.current;
    pending.current = true;
    setBusy(true);
    setError(null);
    const request = attempt.current?.pin === value ? attempt.current : { pin: value, key: settingsIdempotencyKey("pin-login") };
    attempt.current = request;
    try {
      await deviceRequest("login", { pin: value }, request.key);
      if (!current.active) return;
      await signInDevice();
      if (current.active) { setPin(""); attempt.current = null; navigate("/", { replace: true }); }
    } catch (cause) {
      if (current.active) {
        if (cause instanceof DeviceAccessError && cause.status >= 400 && cause.status < 500) {
          attempt.current = null;
          setPin("");
        }
        setError(cause instanceof Error ? cause.message : "No se pudo ingresar. Reintenta.");
        pad.current?.focus({ preventScroll: true });
      }
    } finally { pending.current = false; if (current.active) setBusy(false); }
  }

  function changePin(value: string) {
    if (pending.current || value.length > 4) return;
    attempt.current = null;
    setError(null);
    setPin(value);
    if (value.length === 4) void login(value);
  }

  return <main className="device-access"><section className="device-access-card"><Brand />
    {session?.linked && <div className="device-branch-label">{session.branch_name}</div>}
    <h1>Ingresa tu PIN de miembro</h1>
    {loading && <p role="status">Preparando el acceso...</p>}
    {!loading && session && !session.linked && <p>Este navegador no está vinculado. Abre un enlace de vinculación válido o ingresa con tu correo.</p>}
    {error && <p role="alert" className="device-access-error">{error}</p>}
    {!loading && session?.linked && <>
      <div className="device-pin-pad" ref={pad} tabIndex={0} role="group" aria-label="Teclado PIN de cuatro dígitos" onKeyDown={event => {
        if (/^\d$/.test(event.key)) { event.preventDefault(); if (!event.repeat) changePin(pin + event.key); }
        else if (event.key === "Backspace") { event.preventDefault(); changePin(pin.slice(0, -1)); }
        else if (event.key === "Escape") { event.preventDefault(); changePin(""); }
      }}>
        <div className="device-pin-dots" role="status" aria-label={`${pin.length} de 4 dígitos ingresados`}>{[0, 1, 2, 3].map(i => <span key={i} className={i < pin.length ? "is-filled" : ""} />)}</div>
        <div className="device-keypad">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9].map(digit => <button type="button" key={digit} disabled={busy || pin.length === 4} onClick={() => changePin(pin + digit)}>{digit}</button>)}
          <span aria-hidden="true" /><button type="button" disabled={busy || pin.length === 4} onClick={() => changePin(pin + "0")}>0</button>
          <button type="button" aria-label="Borrar último dígito" disabled={busy} onClick={() => changePin(pin.slice(0, -1))}><Delete /></button>
        </div>
      </div>
      {busy && <p role="status">Ingresando...</p>}
      {error && attempt.current && <button className="button button-secondary" onClick={() => void login(pin)}>Reintentar ingreso</button>}
    </>}
    {error && !session && <button className="button button-secondary" onClick={() => setRetry(retry + 1)}>Reintentar</button>}
    <Link to="/login?metodo=correo">Iniciar sesión con correo electrónico</Link>
  </section></main>;
}
