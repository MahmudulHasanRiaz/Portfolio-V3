// Backups — list, download, delete, manually trigger, and audit.
//
// The Hono API (apps/api/src/routes/admin/backups.ts) serves this
// page at /api/backups (the admin proxy prefixes /api/admin/ — see
// src/app/api/[...path]/route.ts). Super_admin only: the API enforces
// it, and the nav item carries roles: ["super_admin"] too —
// navigation is not a security boundary, the API is.
//
// What is backed up: the database (daily pg_dump, 03:00 Dhaka, keeps
// 30 days) and media (weekly R2 → R2 mirror sync, Sundays). The
// newest R2 object is the source of truth for the "stale" warning —
// GitHub's scheduler has landed up to ~24h late, so a dump older
// than 36h turns the status card red. Dumps hold password hashes,
// emails, lead details and token hashes: downloads stream through
// the Worker (never a public URL) and every download / delete /
// trigger is written to the audit log shown at the bottom.
// Downloads go through fetch + blob (NOT a plain <a href> navigation):
// one click on a plain anchor to an attachment URL made the browser
// issue the download GET twice, so one click wrote two identical
// audit rows (verified live 2026-12-09). A programmatic fetch is
// issued exactly once by this code, so one click logs exactly one
// row. Same pattern as the media page's bulk download.
"use client";

import { useState, useEffect, useCallback } from "react";
import { Button, Card, CardContent, Badge } from "@repo/ui";
import {
  DatabaseBackup,
  Download,
  Trash2,
  RefreshCw,
  AlertTriangle,
  ShieldCheck,
  Clock,
} from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";

interface BackupItem {
  key: string;
  type: "db" | "media";
  size: number;
  lastModified: string | null;
}

interface BackupStatus {
  lastDbBackupAt: string | null;
  lastMediaBackupAt: string | null;
  nextScheduledDbAt: string | null;
  stale: boolean;
  retentionDays: number;
  dbCount: number;
  mediaCount: number;
}

interface AuditEvent {
  id: string;
  actorEmail: string | null;
  action: string | null;
  key: string | null;
  createdAt: string | null;
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function shortKey(key: string): string {
  return key.replace(/^backups\//, "");
}

function fileName(key: string): string {
  return key.slice(key.lastIndexOf("/") + 1) || "backup";
}

export default function BackupsPage() {
  const [backups, setBackups] = useState<BackupItem[]>([]);
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [actionsUrl, setActionsUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<BackupItem | null>(null);
  const [triggerTarget, setTriggerTarget] = useState<"backup-db" | "backup-media" | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/backups");
      const data = (await res.json()) as {
        backups?: BackupItem[];
        status?: BackupStatus;
        actionsUrl?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || "Could not load backups.");
      setBackups(data.backups ?? []);
      setStatus(data.status ?? null);
      setActionsUrl(data.actionsUrl ?? null);
      try {
        const auditRes = await fetch("/api/backups/audit");
        if (auditRes.ok) {
          const auditData = (await auditRes.json()) as {
            events?: AuditEvent[];
          };
          setEvents(auditData.events ?? []);
        }
      } catch {
        // Audit is secondary — a failed audit fetch never hides the list.
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load backups.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    setNotice("");
    try {
      const res = await fetch(
        `/api/backups?key=${encodeURIComponent(deleteTarget.key)}`,
        { method: "DELETE" },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Could not delete backup.");
      setNotice(`Deleted ${shortKey(deleteTarget.key)}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete backup.");
    } finally {
      setBusy(false);
    }
  };

  // One fetch per click, saved via a blob URL — see the header note.
  // The API logs one audit row per download request, so the request
  // count IS the audit count: a plain <a href> navigation issued the
  // GET twice for one click (two identical audit rows, live 2026-12-09).
  const handleDownload = async (item: BackupItem) => {
    if (busy) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const res = await fetch(
        `/api/backups/download?key=${encodeURIComponent(item.key)}`,
      );
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(data.error || "Could not download backup.");
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = fileName(item.key);
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 5000);
      // Refresh the list + audit feed so the new row shows.
      await load();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not download backup.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleTrigger = async () => {
    if (!triggerTarget) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const res = await fetch("/api/backups/trigger", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workflow: triggerTarget }),
      });
      const data = (await res.json()) as {
        error?: string;
        actionsUrl?: string;
      };
      if (!res.ok) throw new Error(data.error || "Could not trigger backup.");
      setNotice(
        `Backup started on GitHub Actions — watch it at ${data.actionsUrl ?? actionsUrl ?? "Actions"}.`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not trigger backup.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: 24,
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <h1
          style={{ fontSize: 24, fontWeight: 700, color: "var(--text-primary)" }}
        >
          Backups
        </h1>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button
            variant="outline"
            onClick={() => setTriggerTarget("backup-db")}
            disabled={busy}
          >
            <RefreshCw size={16} style={{ marginRight: 6 }} />
            Back up database now
          </Button>
          <Button
            variant="outline"
            onClick={() => setTriggerTarget("backup-media")}
            disabled={busy}
          >
            <RefreshCw size={16} style={{ marginRight: 6 }} />
            Back up media now
          </Button>
        </div>
      </div>

      {error && (
        <Card style={{ marginBottom: 16, borderColor: "var(--destructive)" }}>
          <CardContent style={{ padding: 16, fontSize: 14, color: "var(--destructive)" }}>
            {error}
            {actionsUrl && (
              <>
                {" "}
                <a href={actionsUrl} target="_blank" rel="noreferrer">
                  Open GitHub Actions
                </a>
              </>
            )}
          </CardContent>
        </Card>
      )}
      {notice && (
        <Card style={{ marginBottom: 16 }}>
          <CardContent style={{ padding: 16, fontSize: 14, color: "var(--text-primary)" }}>
            {notice}
          </CardContent>
        </Card>
      )}

      {status && (
        <Card
          style={{
            marginBottom: 16,
            borderColor: status.stale ? "var(--destructive)" : undefined,
          }}
        >
          <CardContent
            style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}
          >
            <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
              {status.stale ? (
                <AlertTriangle
                  size={18}
                  style={{ color: "var(--destructive)", flexShrink: 0, marginTop: 2 }}
                />
              ) : (
                <ShieldCheck
                  size={18}
                  style={{ color: "var(--text-muted)", flexShrink: 0, marginTop: 2 }}
                />
              )}
              <div>
                <div style={{ fontWeight: 600, color: "var(--text-primary)" }}>
                  {status.stale
                    ? "Latest database backup is stale"
                    : "Backups are up to date"}
                </div>
                <div style={{ fontSize: 13, color: "var(--text-muted)", marginTop: 4 }}>
                  {status.stale
                    ? "The newest database dump is older than 36 hours — GitHub's scheduler sometimes lands a day late, so check the run in Actions before worrying."
                    : "The newest database dump is less than 36 hours old."}
                </div>
              </div>
            </div>
            <div
              style={{
                display: "flex",
                gap: 16,
                flexWrap: "wrap",
                fontSize: 13,
                color: "var(--text-muted)",
              }}
            >
              <span>
                <Clock size={12} style={{ marginRight: 4 }} />
                Last DB backup: {formatDate(status.lastDbBackupAt)}
              </span>
              <span>Last media backup: {formatDate(status.lastMediaBackupAt)}</span>
              <span>Next DB backup: {formatDate(status.nextScheduledDbAt)}</span>
              <span>
                Retention: {status.retentionDays} days ({status.dbCount} DB,{" "}
                {status.mediaCount} media)
              </span>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent style={{ padding: 16 }}>
          <div
            style={{
              fontWeight: 600,
              color: "var(--text-primary)",
              marginBottom: 12,
              display: "flex",
              alignItems: "center",
              gap: 8,
            }}
          >
            <DatabaseBackup size={18} style={{ color: "var(--text-muted)" }} />
            All backups
          </div>
          {loading ? (
            <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
              Loading backups…
            </div>
          ) : backups.length === 0 ? (
            <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
              No backups found yet. The first database backup runs daily at
              03:00 Dhaka time; use “Back up database now” to run one
              immediately.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {backups.map((b) => (
                <div
                  key={b.key}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    flexWrap: "wrap",
                    borderBottom: "1px solid var(--border, #e5e7eb)",
                    paddingBottom: 8,
                  }}
                >
                  <div style={{ flex: 1, minWidth: 200 }}>
                    <div
                      style={{
                        fontSize: 14,
                        fontWeight: 600,
                        color: "var(--text-primary)",
                        wordBreak: "break-all",
                      }}
                    >
                      {shortKey(b.key)}
                    </div>
                    <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                      {formatDate(b.lastModified)} · {formatBytes(b.size)}
                    </div>
                  </div>
                  <Badge>{b.type === "db" ? "Database" : "Media"}</Badge>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void handleDownload(b)}
                    disabled={busy}
                    title="Download backup"
                  >
                    <Download size={14} style={{ marginRight: 4 }} />
                    Download
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setDeleteTarget(b)}
                    disabled={busy}
                    title="Delete backup"
                  >
                    <Trash2 size={14} />
                  </Button>
                </div>
              ))}
            </div>
          )}
          <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 12 }}>
            Database dumps are kept for {status?.retentionDays ?? 30} days;
            older ones are deleted automatically. Media backups are a mirror
            sync — a file deleted from media is deleted from the backup too.
            To restore, see docs/BACKUP.md (restore into a fresh database,
            never over production).
          </div>
        </CardContent>
      </Card>

      {events.length > 0 && (
        <Card style={{ marginTop: 16 }}>
          <CardContent style={{ padding: 16 }}>
            <div
              style={{
                fontWeight: 600,
                color: "var(--text-primary)",
                marginBottom: 12,
              }}
            >
              Recent activity
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {events.slice(0, 10).map((e) => (
                <div
                  key={e.id}
                  style={{ fontSize: 13, color: "var(--text-muted)" }}
                >
                  {formatDate(e.createdAt)} — {e.actorEmail ?? "unknown"}{" "}
                  {e.action} {e.key ? shortKey(e.key) : ""}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="Delete backup?"
        message={
          deleteTarget
            ? `Delete ${shortKey(deleteTarget.key)}? This cannot be undone.`
            : ""
        }
        onConfirm={handleDelete}
        busy={busy}
      />
      <ConfirmDialog
        open={triggerTarget !== null}
        onOpenChange={(open) => {
          if (!open) setTriggerTarget(null);
        }}
        title="Run a manual backup?"
        message={
          triggerTarget === "backup-media"
            ? "Start the media backup workflow on GitHub Actions now?"
            : "Start the database backup workflow on GitHub Actions now?"
        }
        confirmLabel="Run backup"
        variant="neutral"
        onConfirm={handleTrigger}
        busy={busy}
      />
    </div>
  );
}
