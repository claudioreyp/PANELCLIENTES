import { ChevronDown } from "lucide-react";
import { useState } from "react";
import type { StaffRole } from "../../types/settings";

type RoleOption = { id: StaffRole; name: string; description: string };
const groups: { name: string; options: RoleOption[] }[] = [
  { name: "Pedidos", options: [
    { id: "cashier", name: "Cajero", description: "Gestiona pedidos, cobra en sus cajas asignadas y actualiza la disponibilidad." },
    { id: "waiter", name: "Mesero", description: "Atiende mesas, envía comandas y pasa la cuenta a caja. Puede actualizar la disponibilidad." },
    { id: "kitchen", name: "Cocinero", description: "Atiende comandas digitales y actualiza la disponibilidad de productos." },
  ] },
  { name: "Reportes y estadísticas", options: [
    { id: "sales_analyst", name: "Analista de ventas", description: "Consulta las gráficas y los reportes de ventas de sus sucursales." },
  ] },
  { name: "Gestión", options: [
    { id: "menu_manager", name: "Gestor de menú", description: "Administra productos, personalizaciones y promociones." },
    { id: "branch_manager", name: "Gestor de sucursal", description: "Edita la configuración de las sucursales que tiene asignadas." },
    { id: "members_manager", name: "Gestor de personal", description: "Administra al equipo operativo, revisa el historial de seguridad y vincula dispositivos." },
  ] },
  { name: "Administradores", options: [
    { id: "administrator", name: "Administrador", description: "Gestiona la operación y la configuración del restaurante en sus sucursales." },
  ] },
];

const legacyNames: Partial<Record<StaffRole, string>> = {
  owner: "Titular del restaurante", dispatcher: "Repartidor", manager: "Gestor de sucursal (anterior)",
};

export function memberRoleName(role: StaffRole) {
  return groups.flatMap(group => group.options).find(option => option.id === role)?.name ?? legacyNames[role] ?? role;
}

export function MemberRoles({ roles, assignable, locked = [], onChange }: {
  roles: StaffRole[]; assignable: StaffRole[]; locked?: StaffRole[]; onChange: (roles: StaffRole[]) => void;
}) {
  const [expanded, setExpanded] = useState<string[]>(["Pedidos"]);
  const legacy = roles.filter(role => !groups.some(group => group.options.some(option => option.id === role)));
  return <fieldset className="settings-role-list member-roles">
    <legend>Roles</legend><p>Elige los roles del miembro. Puedes seleccionar más de uno.</p>
    <div className="member-role-groups">{groups.map(group => {
      const options = group.options.filter(option => assignable.includes(option.id) || roles.includes(option.id));
      if (!options.length) return null;
      const count = options.filter(option => roles.includes(option.id)).length;
      const open = expanded.includes(group.name);
      return <div key={group.name} className="member-role-group">
        <button type="button" aria-expanded={open} onClick={() => setExpanded(open ? expanded.filter(item => item !== group.name) : [...expanded, group.name])}>
          <ChevronDown aria-hidden="true" /><strong>{group.name}</strong>
          <small>{count === 1 ? "1 rol seleccionado" : count + " roles seleccionados"}</small>
        </button>
        {open && <div className="member-role-options">{options.map(option => <label key={option.id}>
          <input type="checkbox" checked={roles.includes(option.id)} disabled={!assignable.includes(option.id) || locked.includes(option.id)}
            onChange={event => onChange(event.target.checked ? [...roles, option.id] : roles.filter(role => role !== option.id))} />
          <span><strong>{option.name}</strong><small>{option.description}</small></span>
        </label>)}</div>}
      </div>;
    })}</div>
    {legacy.length > 0 && <p className="member-legacy-roles">Asignación existente: {legacy.map(memberRoleName).join(", ")}.</p>}
  </fieldset>;
}
