import { Link, Navigate } from "react-router";
import { useUser } from "toto-stack/client";
import { UserAuthState } from "toto-stack/shared";
import logo from "@client/assets/logo.svg";
import "@client/styles/landing.css";
import { FaBell, FaBox, FaCode, FaKey, FaShieldAlt, FaTerminal } from "react-icons/fa";

const DOCS_URL = "https://totoluto.github.io/toto-stack/";

const FEATURES = [
  { icon: FaShieldAlt, title: "Secure by default", text: "Sessions, CSRF, rate limits and role-based access, with two-factor authentication required for owners and admins." },
  { icon: FaKey, title: "Accounts built in", text: "First-run setup, user management, access tokens and session revocation, ready on day one." },
  { icon: FaCode, title: "Typed end to end", text: "TypeScript from the Prisma schema to the React client, with services wired by constructor injection." },
  { icon: FaTerminal, title: "Generators", text: "npx toto-cli add route or add service writes the file and registers it for you." },
  { icon: FaBell, title: "Notifications", text: "Email, Discord, Slack and Telegram handlers behind one service." },
  { icon: FaBox, title: "Ships with Docker", text: "Compose files, migrations, health checks and graceful shutdown for production." },
];

export default function Landing() {
  const { authStage } = useUser();

  if (authStage === UserAuthState.AUTHENTICATED) {
    return <Navigate to="/admin" replace />;
  }

  return (
    <div className="landing">
      <header className="landing-nav">
        <Link className="landing-brand" to="/">
          <img src={logo} alt="" width={24} height={24} />
          <span>Stack</span>
        </Link>
        <nav aria-label="Primary">
          <a href={DOCS_URL} rel="noreferrer" target="_blank">Docs</a>
          <Link className="landing-button small" to="/login">Sign in</Link>
        </nav>
      </header>

      <main>
        <section className="landing-hero" aria-labelledby="landing-title">
          <p className="landing-eyebrow">Express · Prisma · React</p>
          <h1 id="landing-title">The secure foundation for your next app.</h1>
          <p className="landing-lead">
            Authentication, roles, sessions and deployment are already done. You write the product.
          </p>
          <div className="landing-actions">
            <Link className="landing-button" to="/login">Sign in</Link>
            <a className="landing-button secondary" href={DOCS_URL} rel="noreferrer" target="_blank">Read the docs</a>
          </div>

          <figure className="landing-terminal" aria-label="Getting started commands">
            <div className="landing-terminal-bar" aria-hidden="true"><span /><span /><span /></div>
            <pre><code>
              <span className="prompt">$</span> npx create-toto-app my-app{"\n"}
              <span className="prompt">$</span> cd my-app && npm install{"\n"}
              <span className="prompt">$</span> npx toto-cli add route invoices --roles admin{"\n"}
              <span className="comment">✔ Created server/routes/InvoicesRoute.ts</span>{"\n"}
              <span className="prompt">$</span> npm run dev
            </code></pre>
          </figure>
        </section>

        <section className="landing-features" aria-labelledby="landing-features-title">
          <h2 id="landing-features-title">Everything a production app needs</h2>
          <ul className="landing-grid">
            {FEATURES.map(({ icon: Icon, title, text }) => (
              <li className="landing-card" key={title}>
                <span className="landing-card-icon" aria-hidden="true"><Icon size={16} /></span>
                <h3>{title}</h3>
                <p>{text}</p>
              </li>
            ))}
          </ul>
        </section>
      </main>

      <footer className="landing-footer">
        <span>Built with toto-stack</span>
        <a href={DOCS_URL} rel="noreferrer" target="_blank">Documentation</a>
      </footer>
    </div>
  );
}
