import { createRoot } from 'react-dom/client';
import { ArrowUpRight, Boxes, Check, CircleDot, Database, FileText, GitBranch, Network, ShieldCheck, Terminal } from 'lucide-react';
import './styles.css';

const foundations = [
  { icon: GitBranch, title: 'One source of truth', detail: 'A private GitHub repository, portable setup, and a reproducible cloud workflow.' },
  { icon: Database, title: 'Durable by design', detail: 'PostgreSQL models for agents, installations, inventory, telemetry, and commands.' },
  { icon: Network, title: 'Built to connect', detail: 'Versioned contracts for HTTPS polling, with space for a real-time transport.' },
  { icon: ShieldCheck, title: 'Explicit trust boundaries', detail: 'Installation-scoped credentials, secret references, and authenticated management.' },
];
function App() {
  return <div className="workspace">
    <aside><a className="brand" href="/" aria-label="Agent Management Platform home"><Boxes size={28} /><span>agent<span className="brand-light"> / platform</span></span></a><div className="side-label">PROJECT WORKSPACE</div><div className="side-item"><CircleDot size={17} /> Foundation <span>01</span></div><div className="side-bottom"><span className="status-dot" /> Phase 1 · Project foundation</div></aside>
    <main><header><span>Workspace <span className="slash">/</span> Overview</span><span className="phase"><GitBranch size={14} /> Foundation preview</span></header>
      <div className="content"><div className="eyebrow"><span /> THE STARTING POINT</div><h1>Your agents.<br /><span>One control plane.</span></h1><p className="intro">The foundation for managing agents across Windows and Linux. Modular by design. Ready for the next stage of development.</p>
        <div className="notice"><Terminal size={20} /><div><strong>Foundation scaffold</strong><p>This preview contains no live fleet data. Authentication, agent enrollment, management screens, and remote commands are planned for the next implementation phase.</p></div></div>
        <section aria-labelledby="foundation-title"><div className="section-heading"><h2 id="foundation-title">A considered foundation</h2><span>ARCHITECTURE / V0.1</span></div><div className="cards">{foundations.map(({ icon: Icon, title, detail }) => <article key={title}><div className="card-icon"><Icon size={20} /></div><h3>{title}</h3><p>{detail}</p></article>)}</div></section>
        <section className="next"><div><div className="eyebrow">WHAT COMES NEXT</div><h2>From foundation to your first agent.</h2><p>The implementation plan begins with dashboard authentication, then agent enrollment and a secure command lifecycle.</p></div><div className="milestones"><span><Check size={16} /> Architecture & contracts</span><span><Check size={16} /> Database migrations & tooling</span><span className="planned"><ArrowUpRight size={16} /> Authentication & fleet management</span></div></section>
        <footer><span><FileText size={15} /> Setup and architecture guides are included in the repository.</span><span>AGENT MANAGEMENT PLATFORM</span></footer>
      </div>
    </main>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App />);
