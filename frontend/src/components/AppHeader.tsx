import { useEffect, useRef, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";

import { useAuth } from "../auth/AuthContext";
import { countUnreadCriticalAlertEvents } from "../api/admin";
import { NotificationBell } from "./NotificationBell";

const UNREAD_POLL_INTERVAL_MS = 45000;

interface NavItem {
  to: string;
  label: string;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

const FLOTAS_GROUP: NavGroup = {
  label: "Flotas",
  items: [
    { to: "/admin/vehiculos", label: "Vehículos" },
    { to: "/admin/trackers", label: "GPS" },
    { to: "/admin/sims", label: "SIMs" }
  ]
};

const ADMIN_GROUP_ITEMS_BASE: NavItem[] = [
  { to: "/admin/empresas", label: "Empresas" }
];

const ADMIN_GROUP_ITEMS_ROOT_ONLY: NavItem[] = [
  { to: "/admin/usuarios", label: "Usuarios" },
  { to: "/admin/clientes", label: "Clientes" }
];

const MENSAJERIA_ITEM: NavItem = { to: "/admin/mensajeria", label: "Mensajería" };
const ALERTAS_ITEM: NavItem = { to: "/alertas", label: "Alertas" };
const RASTREO_ITEM: NavItem = { to: "/rastreo", label: "Rastreo" };

const ESTADISTICAS_GROUP: NavGroup = {
  label: "Estadísticas",
  items: [
    { to: "/estadisticas/eventos-conductor", label: "Eventos de conductor" }
  ]
};

const CHAT_GROUP: NavGroup = {
  label: "Chat interno",
  items: [
    { to: "/tickets", label: "Tickets" },
    { to: "/faq", label: "FAQ" }
  ]
};

const CHAT_ITEM_ROOT_ONLY: NavItem = { to: "/admin/colas", label: "Colas y bot" };

function NavDropdown({ group }: { group: NavGroup }) {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const rootRef = useRef<HTMLDivElement | null>(null);

  const isGroupActive = group.items.some((item) => location.pathname.startsWith(item.to));

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  return (
    <div className="app-nav-dropdown" ref={rootRef}>
      <button
        type="button"
        className={isGroupActive ? "app-nav-link app-nav-link-active" : "app-nav-link"}
        onClick={() => setOpen((prev) => !prev)}
      >
        {group.label}
        <span className="app-nav-caret">▾</span>
      </button>

      {open && (
        <div className="app-nav-dropdown-menu">
          {group.items.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                isActive ? "app-nav-dropdown-link app-nav-dropdown-link-active" : "app-nav-dropdown-link"
              }
              onClick={() => setOpen(false)}
            >
              {item.label}
            </NavLink>
          ))}
        </div>
      )}
    </div>
  );
}

export function AppHeader() {
  const { user, logout } = useAuth();

  const isRoot = user?.role === "root";

  /** El rol cliente no ve FAQ ni Administración (pedido 2026-10-26). */
  const isCliente = user?.role === "cliente";

  const chatGroup: NavGroup = isRoot
    ? { ...CHAT_GROUP, items: [...CHAT_GROUP.items, CHAT_ITEM_ROOT_ONLY] }
    : isCliente
      ? { ...CHAT_GROUP, items: CHAT_GROUP.items.filter((item) => item.to !== "/faq") }
      : CHAT_GROUP;

  const adminGroup: NavGroup = {
    label: "Administración",
    items: isRoot ? [...ADMIN_GROUP_ITEMS_BASE, ...ADMIN_GROUP_ITEMS_ROOT_ONLY] : ADMIN_GROUP_ITEMS_BASE
  };

  const [unreadAlerts, setUnreadAlerts] = useState(0);

  /**
   * Menú hamburguesa — solo visible en pantallas angostas (teléfono,
   * ver .app-menu-toggle en index.css); en computadora la barra se ve
   * completa como siempre. Se cierra solo al navegar.
   */
  const [menuOpen, setMenuOpen] = useState(false);
  const location = useLocation();

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    let cancelled = false;

    async function pollUnread() {
      try {
        const response = await countUnreadCriticalAlertEvents();
        if (!cancelled) {
          setUnreadAlerts(response.pagination.total);
        }
      } catch {
        // Silencioso: el badge es informativo, no bloquea la navegación
        // si falla una consulta de polling puntual.
      }
    }

    pollUnread();
    const interval = setInterval(pollUnread, UNREAD_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  return (
    <header className={menuOpen ? "app-header app-header-open" : "app-header"}>
      <div className="app-header-left">
        <div className="app-brand">DADA DADA Fleet</div>

        <div className="app-header-actions">
        {!isCliente && <NotificationBell />}

        <button
          type="button"
          className="app-menu-toggle"
          onClick={() => setMenuOpen((v) => !v)}
          aria-label={menuOpen ? "Cerrar menú" : "Abrir menú"}
          aria-expanded={menuOpen}
        >
          {menuOpen ? "✕" : "☰"}
          {!menuOpen && unreadAlerts > 0 && <span className="app-nav-badge">{unreadAlerts > 99 ? "99+" : unreadAlerts}</span>}
        </button>
        </div>

        <nav className="app-nav">
          <NavLink
            to="/dashboard"
            className={({ isActive }) =>
              isActive ? "app-nav-link app-nav-link-active" : "app-nav-link"
            }
          >
            Dashboard
          </NavLink>

          <NavDropdown group={FLOTAS_GROUP} />

          <NavLink
            to={RASTREO_ITEM.to}
            className={({ isActive }) =>
              isActive ? "app-nav-link app-nav-link-active" : "app-nav-link"
            }
          >
            {RASTREO_ITEM.label}
          </NavLink>

          <NavLink
            to={ALERTAS_ITEM.to}
            className={({ isActive }) =>
              isActive ? "app-nav-link app-nav-link-active" : "app-nav-link"
            }
          >
            {ALERTAS_ITEM.label}
            {unreadAlerts > 0 && <span className="app-nav-badge">{unreadAlerts > 99 ? "99+" : unreadAlerts}</span>}
          </NavLink>

          <NavDropdown group={chatGroup} />
          <NavDropdown group={ESTADISTICAS_GROUP} />
          {!isCliente && <NavDropdown group={adminGroup} />}

          {isRoot && (
            <NavLink
              to={MENSAJERIA_ITEM.to}
              className={({ isActive }) =>
                isActive ? "app-nav-link app-nav-link-active" : "app-nav-link"
              }
            >
              {MENSAJERIA_ITEM.label}
            </NavLink>
          )}
        </nav>
      </div>

      <div className="app-header-right">
        <span className="app-user">{user?.username}</span>
        <button className="btn-secondary" onClick={logout}>
          Cerrar sesión
        </button>
      </div>
    </header>
  );
}
