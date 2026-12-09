import Link from "next/link";
import { Suspense } from "react";
import {
  Calendar,
  FolderKanban,
  ListChecks,
  Newspaper,
  Receipt,
  Users,
} from "lucide-react";
import { getServerSession } from "@/lib/get-server-session";
import { listContent } from "@/actions/content";
import { getActiveLeadCount, getOpenInvoiceCount } from "@/actions/dashboard";
import { KpiCardSkeleton } from "@/components/dashboard/skeletons";

// Live counts + session are per-request: this page must not be statically
// prerendered at build time (prerendering would throw "Authentication
// required" from listContent, which needs a session).
export const dynamic = "force-dynamic";

// Streaming (Phase 2): the shell — title, subtitle, quick actions —
// renders immediately, and each live KPI card streams in behind a
// layout-matched skeleton as its own source resolves. Previously the
// page awaited the session + all four counts in one Promise.all before
// ANY HTML was sent, so a slow source (cold Hono/Neon wake) blanked the
// whole dashboard. Each widget fetches independently (see the
// 2026-10-28 outage note on the safe helpers below) and is wrapped in
// its own <Suspense> boundary, so one slow/failing source delays only
// its own card.

// Each widget count is fetched INDEPENDENTLY. Previously all four counts
// ran in a single Promise.all, so ONE failing source rejected the whole
// page into the /dashboard error boundary ("Something went wrong") while
// the sidebar/topbar still rendered — that is exactly the 2026-10-28
// outage: the finance page kept working because it uses its own API route
// and fresh DB clients, but a source on this page (a session-validation
// flap inside an RSC render, a stuck shared-DB-client pool, a locked
// table) can fail while the rest of the app is healthy. So every source
// below is isolated: on failure it logs server-side (visible in the
// container log, so the failing source can still be identified) and falls
// back to 0, and the page ALWAYS renders its widgets + quick actions.
// These helpers must never throw: the Hono calls live inside the try
// blocks too, so a failing source degrades to 0 instead of blanking
// the page.
async function safeContentCount(type: "projects" | "posts"): Promise<number> {
  try {
    const res = await listContent(type, { pageSize: 1 });
    return Number(res.pagination?.total ?? 0);
  } catch (error) {
    console.error(`[dashboard] ${type} count failed:`, error);
    return 0;
  }
}

async function safeActiveLeadCount(): Promise<number> {
  try {
    return await getActiveLeadCount();
  } catch (error) {
    console.error("[dashboard] Active Leads count failed:", error);
    return 0;
  }
}

async function safeOpenInvoiceCount(): Promise<number> {
  try {
    return await getOpenInvoiceCount();
  } catch (error) {
    console.error("[dashboard] Open Invoices count failed:", error);
    return 0;
  }
}

const cardStyle: React.CSSProperties = {
  padding: 18,
  borderRadius: 14,
  border: "1px solid var(--border)",
  backgroundColor: "var(--surface, var(--bg-card, var(--bg-primary)))",
  boxShadow: "var(--shadow-sm, 0 1px 2px rgba(16, 22, 19, 0.05))",
};

function KpiCard({
  label,
  value,
  foot,
  href,
  icon: Icon,
}: {
  label: string;
  value: string;
  foot: string;
  href: string | null;
  icon: React.ComponentType<{ size?: number | string }>;
}) {
  // Icons + foot lines are display-only: values still come from the live
  // sources above. No delta pills and no sparklines — no delta/sparkline
  // data exists for these widgets, and none is invented.
  const body = (
    <>
      <div
        style={{
          width: 38,
          height: 38,
          borderRadius: 10,
          backgroundColor: "var(--accent-soft, var(--bg-active))",
          color: "var(--accent-ink, var(--brand))",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          marginBottom: 14,
        }}
      >
        <Icon size={19} />
      </div>
      <div
        style={{
          fontSize: 12.5,
          fontWeight: 700,
          color: "var(--text-muted)",
          marginBottom: 4,
        }}
      >
        {label}
      </div>
      <div
        style={{
          fontSize: 29,
          fontWeight: 800,
          lineHeight: 1.15,
          letterSpacing: "-0.02em",
          color: "var(--text-primary)",
        }}
      >
        {value}
      </div>
      <div style={{ fontSize: 12.3, color: "var(--text-muted)", marginTop: 6 }}>
        {foot}
      </div>
    </>
  );
  return href ? (
    <Link
      href={href}
      style={{ ...cardStyle, display: "block", textDecoration: "none" }}
    >
      {body}
    </Link>
  ) : (
    <div style={cardStyle}>{body}</div>
  );
}

// Widget counts come from the dashboard's EXISTING data sources — no new
// API routes. Definitions:
// - Total Projects: all content items of type "projects" (any status).
// - Active Leads: leads whose status is not a terminal state. Terminal
//   states are 'won', 'lost', 'archived' — the same definition the CRM
//   follow-up queue uses (lead-repository.ts). Served by Hono
//   GET /api/admin/leads/stats (actions/dashboard.ts).
// - Blog Posts: all content items of type "posts" (any status).
// - Open Invoices: invoices with status "sent" (issued, unpaid). Drafts
//   are not issued yet; paid/cancelled are closed. Served by Hono
//   GET /api/admin/finance/invoices?status=sent (actions/dashboard.ts).
// - Pending Tasks / Upcoming Events: NO existing server source (workflow
//   tasks are never persisted — create-task only returns data; the
//   events module was never built and artist_events has no queries), so
//   those two widgets stay exactly as they were. Do not read numbers
//   into them — they are placeholders until their modules exist.
async function ProjectsWidget() {
  const count = await safeContentCount("projects");
  return (
    <KpiCard
      label="Total Projects"
      value={String(count)}
      icon={FolderKanban}
      foot="All content items, any status"
      href="/dashboard/projects"
    />
  );
}

async function LeadsWidget() {
  const count = await safeActiveLeadCount();
  return (
    <KpiCard
      label="Active Leads"
      value={String(count)}
      icon={Users}
      foot="Excludes won, lost & archived"
      href="/dashboard/crm"
    />
  );
}

async function PostsWidget() {
  const count = await safeContentCount("posts");
  return (
    <KpiCard
      label="Blog Posts"
      value={String(count)}
      icon={Newspaper}
      foot="All posts, any status"
      href="/dashboard/blog"
    />
  );
}

async function InvoicesWidget() {
  const count = await safeOpenInvoiceCount();
  return (
    <KpiCard
      label="Open Invoices"
      value={String(count)}
      icon={Receipt}
      foot="Issued & unpaid (status: sent)"
      href="/dashboard/finance/invoices"
    />
  );
}

// The greeting needs the session, but the rest of the shell must not
// wait for it: it streams in behind the static "Welcome back" fallback.
async function WelcomeLine() {
  const session = await getServerSession();
  return (
    <>Welcome back{session?.user?.name ? `, ${session.user.name}` : ""}</>
  );
}

export default function DashboardHome() {
  // Quick actions link ONLY to routes verified to exist as dashboard pages
  // (each has its own page.tsx under apps/dashboard/src/app/dashboard/).
  // No dead links: /dashboard/system has no page and is deliberately absent.
  const quickActions = [
    { label: "Finance", description: "Invoices, payments & expenses", href: "/dashboard/finance" },
    { label: "CRM", description: "Leads & pipeline", href: "/dashboard/crm" },
    { label: "Content", description: "Pages, posts & media", href: "/dashboard/content" },
    { label: "Projects", description: "Project content", href: "/dashboard/projects" },
    { label: "Proposals", description: "Proposal documents", href: "/dashboard/proposals" },
    { label: "Settings", description: "Site & account settings", href: "/dashboard/settings" },
  ];

  return (
    <div>
      {/* Grid breakpoints live in a plain <style> tag: this is a server
          component and the KPI grid needs real media queries (3 cols, 2
          cols ≤1180px, 1 col ≤560px), which inline styles cannot express. */}
      <style>{`
        .ov-kpi-grid, .ov-qa-grid {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 14px;
        }
        @media (max-width: 1180px) {
          .ov-kpi-grid, .ov-qa-grid {
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }
        }
        @media (max-width: 560px) {
          .ov-kpi-grid, .ov-qa-grid {
            grid-template-columns: minmax(0, 1fr);
          }
        }
      `}</style>

      <h1
        style={{
          fontSize: "clamp(21px, 2.5vw, 27px)",
          fontWeight: 800,
          letterSpacing: "-0.02em",
          color: "var(--text-primary)",
          margin: "0 0 8px",
          lineHeight: 1.2,
        }}
      >
        Dashboard
      </h1>
      <p style={{ fontSize: 14, color: "var(--text-muted)", margin: "0 0 24px" }}>
        <Suspense fallback="Welcome back">
          <WelcomeLine />
        </Suspense>
      </p>

      <div className="ov-kpi-grid" style={{ marginBottom: 32 }}>
        <Suspense fallback={<KpiCardSkeleton />}>
          <ProjectsWidget />
        </Suspense>
        <Suspense fallback={<KpiCardSkeleton />}>
          <LeadsWidget />
        </Suspense>
        <Suspense fallback={<KpiCardSkeleton />}>
          <PostsWidget />
        </Suspense>
        <KpiCard
          label="Pending Tasks"
          value="0"
          icon={ListChecks}
          foot="No live source yet"
          href={null}
        />
        <KpiCard
          label="Upcoming Events"
          value="0"
          icon={Calendar}
          foot="No live source yet"
          href={null}
        />
        <Suspense fallback={<KpiCardSkeleton />}>
          <InvoicesWidget />
        </Suspense>
      </div>

      <h2 style={{ fontSize: 18, fontWeight: 700, color: "var(--text-primary)", margin: "0 0 16px" }}>
        Quick actions
      </h2>
      <div className="ov-qa-grid">
        {quickActions.map((action) => (
          <Link
            key={action.href}
            href={action.href}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 16,
              padding: 18,
              borderRadius: 14,
              border: "1px solid var(--border)",
              backgroundColor: "var(--surface, var(--bg-card, var(--bg-primary)))",
              boxShadow:
                "var(--shadow-sm, 0 1px 2px rgba(16, 22, 19, 0.05))",
              textDecoration: "none",
            }}
          >
            <span>
              <span
                style={{
                  display: "block",
                  fontSize: 14,
                  fontWeight: 700,
                  color: "var(--text-primary)",
                  marginBottom: 4,
                }}
              >
                {action.label}
              </span>
              <span style={{ display: "block", fontSize: 13, color: "var(--text-muted)" }}>
                {action.description}
              </span>
            </span>
            <span style={{ fontSize: 18, color: "var(--accent-ink, var(--brand))", flexShrink: 0 }} aria-hidden="true">
              →
            </span>
          </Link>
        ))}
      </div>
    </div>
  );
}
