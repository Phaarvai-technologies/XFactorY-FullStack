import Link from "next/link";
import { ManufacturerExploreCard } from "@/components/home/ManufacturerExploreCard";
import { ROLE_PORTALS } from "@/lib/roles/portals";

type HomePersona = {
  title: string;
  job: string;
  iconId: string;
  href: string;
};

const MANUFACTURER_PERSONA = {
  title: "Manufacturer",
  job: "Have your machines recorded and verified once, then put your spare capacity in front of buyers who need it.",
  iconId: "ico-manufacturer",
} as const;

const HOME_PERSONAS: HomePersona[] = [
  {
    title: ROLE_PORTALS.visionary.name,
    job: "Find verified factories with real spare capacity for your product, and send your requirement to the right one.",
    iconId: "ico-visionary",
    href: ROLE_PORTALS.visionary.explorePath,
  },
  {
    title: ROLE_PORTALS.vendor.name,
    job: "Connect with manufacturers and businesses that need the materials, components, and services you provide.",
    iconId: "ico-vendor",
    href: ROLE_PORTALS.vendor.explorePath,
  },
  {
    title: ROLE_PORTALS.investor.name,
    job: "Discover promising manufacturing opportunities, businesses, and emerging market potential.",
    iconId: "ico-investor",
    href: ROLE_PORTALS.investor.explorePath,
  },
  {
    title: ROLE_PORTALS.labour_supplier.name,
    job: "Connect skilled workers and labour teams with manufacturers that need reliable production support.",
    iconId: "ico-labour",
    href: ROLE_PORTALS.labour_supplier.explorePath,
  },
  {
    title: ROLE_PORTALS.logistics_provider.name,
    job: "Move materials and finished goods efficiently across the manufacturing and supply chain network.",
    iconId: "ico-logistics",
    href: ROLE_PORTALS.logistics_provider.explorePath,
  },
  {
    title: ROLE_PORTALS.legal_writer.name,
    job: "Support manufacturing businesses with contracts, legal documentation, compliance, and audit requirements.",
    iconId: "ico-legal",
    href: ROLE_PORTALS.legal_writer.explorePath,
  },
  {
    title: ROLE_PORTALS.market_lead.name,
    job: "Connect products and manufacturing capabilities with buyers, markets, and distribution opportunities.",
    iconId: "ico-market",
    href: ROLE_PORTALS.market_lead.explorePath,
  },
];

/** Open in the pilot (product stage, Dec 2026): factory owners and the visionaries / buyers who
 * need capacity. The other roles are shown as coming later in the pilot. */
const OPEN_NOW = HOME_PERSONAS.slice(0, 1);
const LATER = HOME_PERSONAS.slice(1);

function PersonaCard({ persona, later = false }: { persona: HomePersona; later?: boolean }) {
  return (
    <Link
      href={persona.href}
      className="p-card"
      aria-label={`${persona.title} — ${persona.job}`}
    >
      <div className="p-illustration-wrap">
        <svg className="p-illustration" aria-hidden="true">
          <use href={`#${persona.iconId}`} />
        </svg>
      </div>
      <div className="p-title">{persona.title}</div>
      <div className="p-job">{persona.job}</div>
      <div className="p-link">{later ? "Coming later in the pilot →" : "Explore role →"}</div>
    </Link>
  );
}

export function PersonasSection() {
  return (
    <section className="personas" id="explore">
      <div className="wrap">
        <div className="section-head">
          <h2>Built for both sides of the factory gate.</h2>
          <p className="desc">
            The pilot is open to factory owners with spare capacity, and to the visionaries
            and buyers who need it. You can use both roles
            <br className="desc-break" /> with one account.
          </p>
        </div>

        <div className="persona-grid">
          <ManufacturerExploreCard
            title={MANUFACTURER_PERSONA.title}
            job={MANUFACTURER_PERSONA.job}
            iconId={MANUFACTURER_PERSONA.iconId}
          />
          {OPEN_NOW.map((persona) => (
            <PersonaCard key={persona.title} persona={persona} />
          ))}
        </div>

        <div className="section-head" style={{ marginTop: 48 }}>
          <h2>More roles later in the pilot</h2>
          <p className="desc">
            Vendors, investors, labour suppliers, logistics providers, legal and audit partners
            and market leads will join as the pilot grows.
          </p>
        </div>

        <div className="persona-grid">
          {LATER.map((persona) => (
            <PersonaCard key={persona.title} persona={persona} later />
          ))}
        </div>
      </div>
    </section>
  );
}
