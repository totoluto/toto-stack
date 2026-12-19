import { Link } from "react-router";
import { useUser } from "toto-stack/client";
import "@client/styles/panels.css";
import { roleLabels } from "@client/lib/roles";
import { FaUser, FaTerminal } from "react-icons/fa";

const NEXT_STEPS = [
  { command: "npx toto-cli add route <Name>", text: "An API route in server/routes, registered for you." },
  { command: "npx toto-cli add service <Name>", text: "A service in server/services, injected where you pass it." },
  { command: "client/src/AppRoutes.tsx", text: "Add pages to the client router." },
];

export default function Dashboard() {
  const { user } = useUser();

  if (!user) {
    return (
      <section className="page-container">
        <div className="empty-state">
          <p role="status">Loading user data…</p>
        </div>
      </section>
    );
  }

  return (
    <section className="page-container">
      <header className="page-header">
        <div>
          <h1>Welcome, {user.username}</h1>
          <div className="page-meta"><span>Dashboard</span></div>
        </div>
      </header>

      <div className="dashboard-grid">
        <article className="plate-panel">
          <div className="panel-header">
            <FaUser size={18} aria-hidden="true" />
            <h2>Account</h2>
          </div>
          <dl className="compact-list">
            <div className="compact-row"><dt>Username</dt><dd>{user.username}</dd></div>
            <div className="compact-row"><dt>Roles</dt><dd>{roleLabels(user.roles, "No roles")}</dd></div>
          </dl>
          <Link className="panel-link" to="/admin/settings">Manage account and security →</Link>
        </article>

        <article className="plate-panel">
          <div className="panel-header">
            <FaTerminal size={18} aria-hidden="true" />
            <h2>Build your app</h2>
          </div>
          <dl className="compact-list stacked">
            {NEXT_STEPS.map(({ command, text }) => (
              <div className="compact-row" key={command}><dt><code>{command}</code></dt><dd>{text}</dd></div>
            ))}
          </dl>
        </article>
      </div>
    </section>
  );
}
