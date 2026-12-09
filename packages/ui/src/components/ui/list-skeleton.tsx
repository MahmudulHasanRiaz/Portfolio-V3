"use client";

import { cn } from "../../lib/utils";
import { Card, CardContent } from "./card";
import { Skeleton } from "./skeleton";

// Shared layout-matched loading skeletons for the dashboards (admin +
// portal, Phase 2 streaming work). Each skeleton mirrors the exact
// dimensions of the real content it stands in for — same Card, same
// padding, same row heights — so swapping in the real rows causes no
// layout shift. They use the existing `Skeleton` primitive (animate-pulse
// + bg-muted), so they follow the active theme (dark/light) with no extra
// CSS. No text, no spinners: a skeleton, not a "Loading..." line.

interface ListRowSkeletonProps {
  /** How many skeleton rows to render. */
  rows?: number;
  /** Show the 56x40 list-thumb block (admin projects/blog rows). */
  thumb?: boolean;
  className?: string;
}

/** Skeleton rows matching the admin/portal list cards (Card, 12px 16px
 *  padding, title + meta lines, badge on the right). */
function ListRowSkeleton({ rows = 6, thumb = false, className }: ListRowSkeletonProps) {
  return (
    <div className={cn("flex flex-col gap-2", className)} aria-hidden="true">
      {Array.from({ length: rows }).map((_, i) => (
        <Card key={i}>
          <CardContent
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              padding: "12px 16px",
              gap: 12,
            }}
          >
            {thumb ? (
              <Skeleton
                style={{ width: 56, height: 40, borderRadius: 6, flexShrink: 0 }}
              />
            ) : null}
            <div style={{ flex: 1, minWidth: 0 }}>
              <Skeleton style={{ width: "55%", height: 16, marginBottom: 6 }} />
              <Skeleton style={{ width: "35%", height: 13 }} />
            </div>
            <Skeleton
              style={{ width: 64, height: 22, borderRadius: 999, flexShrink: 0 }}
            />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

/** Skeleton stat card matching the portal dashboard stat cards (Card,
 *  20px padding, 48px icon box, 28px number, 13px label). */
function StatCardSkeleton() {
  return (
    <Card aria-hidden="true">
      <CardContent
        style={{ display: "flex", alignItems: "center", gap: 16, padding: 20 }}
      >
        <Skeleton
          style={{ width: 48, height: 48, borderRadius: 12, flexShrink: 0 }}
        />
        <div style={{ flex: 1, minWidth: 0 }}>
          <Skeleton style={{ width: 56, height: 28, marginBottom: 6 }} />
          <Skeleton style={{ width: 110, height: 13 }} />
        </div>
      </CardContent>
    </Card>
  );
}

/** Skeleton for a portal detail page (title bar + meta bar + one Card
 *  with text rows). Section-level match: the real detail header and its
 *  first card land in the same place. */
function DetailSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div aria-hidden="true">
      <Skeleton style={{ width: 240, height: 28, marginBottom: 8 }} />
      <Skeleton style={{ width: 320, height: 16, marginBottom: 24 }} />
      <Card>
        <CardContent
          style={{
            padding: 20,
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          {Array.from({ length: rows }).map((_, i) => (
            <Skeleton
              key={i}
              style={{
                width: i % 3 === 0 ? "85%" : i % 3 === 1 ? "65%" : "75%",
                height: 14,
              }}
            />
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

/** Skeleton for the analytics stat-card grids (Card, 20px padding,
 *  13px label + 28px value), same grid as the real cards. */
function StatGridSkeleton({ cards = 5 }: { cards?: number }) {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))",
        gap: 16,
      }}
      aria-hidden="true"
    >
      {Array.from({ length: cards }).map((_, i) => (
        <Card key={i}>
          <CardContent style={{ padding: 20 }}>
            <Skeleton style={{ width: 90, height: 13, marginBottom: 4 }} />
            <Skeleton style={{ width: 70, height: 28 }} />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

/** Skeleton for the admin data tables (full-width table, header bar
 *  row + body rows with the same cell padding as the real tables). */
function TableSkeleton({ columns = 6, rows = 8 }: { columns?: number; rows?: number }) {
  return (
    <div style={{ overflowX: "auto" }} aria-hidden="true">
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
        <thead>
          <tr>
            {Array.from({ length: columns }).map((_, i) => (
              <th
                key={i}
                style={{ textAlign: "left", padding: "10px 12px", borderBottom: "1px solid var(--border)" }}
              >
                <Skeleton style={{ width: 80, height: 13 }} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }).map((_, r) => (
            <tr key={r} style={{ borderBottom: "1px solid var(--border)" }}>
              {Array.from({ length: columns }).map((_, c) => (
                <td key={c} style={{ padding: "12px" }}>
                  <Skeleton style={{ width: c === 0 ? 110 : "75%", height: 14 }} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Skeleton for a settings form (label + input + hint per field, same
 *  20px stack gap as the real forms). The page title/intro stay
 *  visible above; only the form area waits. */
function FormSkeleton({ fields = 4 }: { fields?: number }) {
  return (
    <div
      style={{ display: "flex", flexDirection: "column", gap: 20 }}
      aria-hidden="true"
    >
      {Array.from({ length: fields }).map((_, i) => (
        <div key={i}>
          <Skeleton style={{ width: 120, height: 13, marginBottom: 6 }} />
          <Skeleton style={{ width: "100%", height: 38, borderRadius: 8 }} />
          <Skeleton style={{ width: "60%", height: 12, marginTop: 6 }} />
        </div>
      ))}
    </div>
  );
}

export { ListRowSkeleton, StatCardSkeleton, DetailSkeleton, StatGridSkeleton, TableSkeleton, FormSkeleton };
export type { ListRowSkeletonProps };
