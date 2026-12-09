import { Skeleton } from "@repo/ui";

// Layout-matched loading skeletons for the admin dashboard (Phase 2
// streaming work). Each skeleton mirrors the exact dimensions of the real
// shell it stands in for — sidebar 268px, 64px brand row, 64px topbar,
// KPI cards — so the real shell landing causes no layout shift. The
// previous behaviour was a bare centred "Loading..." while the client
// session fetch resolved (seconds on a cold Hono/Neon wake, with the
// whole dashboard blank). The session provider is untouched (its PR #75
// retries still run); only what renders during isLoading changes.

/** One KPI card skeleton: same padding/border/radius as the real card
 *  on the dashboard home (padding 18, 38px icon box, label, 29px value,
 *  footnote). */
export function KpiCardSkeleton() {
  return (
    <div
      style={{
        padding: 18,
        borderRadius: 14,
        border: "1px solid var(--border)",
        backgroundColor: "var(--surface, var(--bg-card, var(--bg-primary)))",
        boxShadow: "var(--shadow-sm, 0 1px 2px rgba(16, 22, 19, 0.05))",
      }}
      aria-hidden="true"
    >
      <Skeleton
        style={{ width: 38, height: 38, borderRadius: 10, marginBottom: 14 }}
      />
      <Skeleton style={{ width: 100, height: 13, marginBottom: 4 }} />
      <Skeleton style={{ width: 60, height: 29, marginBottom: 6 }} />
      <Skeleton style={{ width: 140, height: 12 }} />
    </div>
  );
}

/** Dashboard-home content skeleton: title + subtitle + the 6-card KPI
 *  grid. Same markup the route-level loading.tsx used to inline. */
export function KpiGridSkeleton() {
  return (
    <div aria-hidden="true">
      <Skeleton style={{ width: 200, height: 28, marginBottom: 8, borderRadius: 4 }} />
      <Skeleton style={{ width: 300, height: 16, marginBottom: 24, borderRadius: 4 }} />
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))",
          gap: 16,
        }}
      >
        {Array.from({ length: 6 }).map((_, i) => (
          <KpiCardSkeleton key={i} />
        ))}
      </div>
    </div>
  );
}

/** Full dashboard-shell skeleton: sidebar + topbar + content. Shown
 *  while the client session fetch is still resolving, so the shell
 *  paints immediately instead of a blank "Loading..." screen. */
export function ShellSkeleton() {
  return (
    <div
      style={{
        display: "flex",
        height: "100vh",
        overflow: "hidden",
        backgroundColor: "var(--bg-primary)",
      }}
      aria-hidden="true"
    >
      {/* Sidebar: 268px, 64px brand row, nav rows */}
      <div
        style={{
          width: 268,
          minWidth: 268,
          height: "100vh",
          borderRight: "1px solid var(--border)",
          backgroundColor: "var(--surface, var(--bg-secondary))",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            height: 64,
            minHeight: 64,
            display: "flex",
            alignItems: "center",
            padding: "0 16px",
            borderBottom: "1px solid var(--border)",
            gap: 12,
          }}
        >
          <Skeleton style={{ width: 34, height: 34, borderRadius: 10, flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <Skeleton style={{ width: 110, height: 15, marginBottom: 5 }} />
            <Skeleton style={{ width: 150, height: 11 }} />
          </div>
        </div>
        <div style={{ flex: 1, padding: "12px 16px", display: "flex", flexDirection: "column", gap: 4 }}>
          {Array.from({ length: 10 }).map((_, i) => (
            <div
              key={i}
              style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px" }}
            >
              <Skeleton style={{ width: 18, height: 18, borderRadius: 4, flexShrink: 0 }} />
              <Skeleton
                style={{ width: i % 3 === 0 ? 120 : i % 3 === 1 ? 90 : 140, height: 13 }}
              />
            </div>
          ))}
        </div>
      </div>

      {/* Right column: 64px topbar + content */}
      <div
        style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", minWidth: 0 }}
      >
        <div
          style={{
            height: 64,
            minHeight: 64,
            borderBottom: "1px solid var(--border)",
            display: "flex",
            alignItems: "center",
            padding: "0 16px",
            gap: 12,
          }}
        >
          <Skeleton style={{ width: 180, height: 14 }} />
          <div style={{ flex: 1 }} />
          <Skeleton style={{ width: "min(320px, 34vw)", height: 38, borderRadius: 999 }} />
          <Skeleton style={{ width: 32, height: 32, borderRadius: 999 }} />
          <Skeleton style={{ width: 32, height: 32, borderRadius: 999 }} />
          <Skeleton style={{ width: 120, height: 36, borderRadius: 999 }} />
        </div>
        <main
          style={{
            flex: 1,
            overflow: "auto",
            padding: "28px 24px 56px",
            backgroundColor: "var(--bg, var(--bg-primary))",
          }}
        >
          <div style={{ maxWidth: 1560, margin: "0 auto", width: "100%" }}>
            <KpiGridSkeleton />
          </div>
        </main>
      </div>
    </div>
  );
}
