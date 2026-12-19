"use client";

import { useState, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle, Button, ListRowSkeleton } from "@repo/ui";
import { Trash2, UserPlus } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";

interface AbandonedLead {
  id: string;
  email: string | null;
  phone: string | null;
  phoneNormalized?: string | null;
  sourcePage: string | null;
  metadata: Record<string, unknown> | null;
  status?: string | null;
  convertedLeadId?: string | null;
  firstSeenAt?: string | null;
  updatedAt?: string | null;
  capturedAt: string;
}

const PAGE_SIZE = 20;

interface RecoveryQueueProps {
  refreshKey: number;
  onRecovered?: () => void;
}

export function RecoveryQueue({ refreshKey, onRecovered }: RecoveryQueueProps) {
  const [leads, setLeads] = useState<AbandonedLead[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [showConverted, setShowConverted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [recoveringId, setRecoveringId] = useState<string | null>(null);

  const fetchLeads = () => {
    setLoading(true);
    setError("");
    const params = new URLSearchParams({
      limit: String(PAGE_SIZE),
      offset: String(page * PAGE_SIZE),
    });
    if (showConverted) params.set("status", "all");
    fetch(`/api/abandoned?${params.toString()}`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data) => {
        // Paginated shape { items, total }; tolerate the old bare
        // array during rollout.
        if (Array.isArray(data)) {
          setLeads(data);
          setTotal(data.length);
        } else {
          setLeads(Array.isArray(data?.items) ? data.items : []);
          setTotal(typeof data?.total === "number" ? data.total : 0);
        }
      })
      .catch(() => setError("Could not load abandoned leads."))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    fetchLeads();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey, page, showConverted]);

  // After a delete/recover empties the last page, step back one.
  useEffect(() => {
    if (!loading && leads.length === 0 && page > 0 && total > 0) {
      setPage(page - 1);
    }
  }, [loading, leads.length, page, total]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  // One-tap contact links. Digits come from phoneNormalized when
  // present (8801…), else are derived from the stored phone.
  const contactDigits = (lead: AbandonedLead): string | null => {
    if (lead.phoneNormalized) return lead.phoneNormalized;
    if (!lead.phone) return null;
    const digits = lead.phone.replace(/\D/g, "");
    if (/^8801\d{9}$/.test(digits)) return digits;
    if (/^01\d{9}$/.test(digits)) return `88${digits}`;
    return digits || null;
  };

  const handleDelete = async (id: string) => {
    const res = await fetch(`/api/abandoned/${id}`, { method: "DELETE" });
    if (res.ok) {
      fetchLeads();
      return;
    }
    const json = await res.json().catch(() => null);
    setError(json?.error ?? `Failed to delete abandoned lead (${res.status})`);
  };

  const displayName = (lead: AbandonedLead) => {
    const metaName = lead.metadata?.name;
    if (typeof metaName === "string" && metaName.trim()) return metaName.trim();
    return lead.email || lead.phone || "Unknown";
  };

  // Recover turns an abandoned capture into a real lead (manual entry,
  // with the capture page recorded in the message), then removes it
  // from the queue. Nothing is invented: no name is guessed when the
  // capture has none — the lead is created with the captured contact.
  const handleRecover = async (lead: AbandonedLead) => {
    setError("");
    setRecoveringId(lead.id);
    try {
      const metaName = lead.metadata?.name;
      const res = await fetch("/api/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: typeof metaName === "string" && metaName.trim() ? metaName.trim() : null,
          email: lead.email ?? "",
          phone: lead.phone ?? "",
          leadSource: "manual_entry",
          message: `Recovered from abandoned lead captured on ${lead.sourcePage ?? "unknown page"}.`,
        }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        setError(json?.error ?? `Failed to recover lead (${res.status})`);
        return;
      }
      const del = await fetch(`/api/abandoned/${lead.id}`, { method: "DELETE" });
      if (!del.ok) {
        setError("Lead was created, but the abandoned entry could not be removed. Refresh to check the queue.");
        return;
      }
      fetchLeads();
      onRecovered?.();
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    } finally {
      setRecoveringId(null);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Abandoned Lead Recovery</CardTitle>
      </CardHeader>
      <CardContent>
        {error && (
          <div style={{ color: "var(--danger, #c0392b)", fontSize: 13, marginBottom: 12 }}>{error}</div>
        )}
        {loading ? (
          <ListRowSkeleton rows={4} />
        ) : leads.length === 0 ? (
          <div style={{ textAlign: "center", padding: 24, color: "var(--text-muted)" }}>No abandoned leads to recover</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {leads.map((lead) => (
              <Card key={lead.id}>
                <CardContent style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px 16px", gap: 8, flexWrap: "wrap" }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 14, color: "var(--text-primary)" }}>
                      {displayName(lead)}
                    </div>
                    <div style={{ fontSize: 13, color: "var(--text-muted)", marginTop: 2 }}>
                      {lead.email && displayName(lead) !== lead.email && <span>{lead.email}</span>}
                      {lead.phone && <span>{lead.email && displayName(lead) !== lead.email ? " · " : ""}{lead.phone}</span>}
                      {lead.sourcePage && <span> · From: {lead.sourcePage}</span>}
                      {lead.capturedAt && <span> · {new Date(lead.capturedAt).toLocaleDateString()}</span>}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 4, alignItems: "center", flexWrap: "wrap" }}>
                    {lead.status === "converted" && (
                      <span style={{ fontSize: 12, fontWeight: 600, color: "var(--success, #1a7f37)", border: "1px solid var(--success, #1a7f37)", borderRadius: 999, padding: "2px 8px" }}>
                        Converted
                      </span>
                    )}
                    {lead.email && (
                      <Button variant="ghost" size="sm" asChild>
                        <a href={`mailto:${lead.email}`}>Email</a>
                      </Button>
                    )}
                    {contactDigits(lead) && (
                      <>
                        <Button variant="ghost" size="sm" asChild>
                          <a href={`tel:+${contactDigits(lead)}`}>Call</a>
                        </Button>
                        <Button variant="ghost" size="sm" asChild>
                          <a href={`https://wa.me/${contactDigits(lead)}`} target="_blank" rel="noreferrer">WhatsApp</a>
                        </Button>
                      </>
                    )}
                    {lead.status !== "converted" && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={recoveringId === lead.id}
                        onClick={() => void handleRecover(lead)}
                      >
                        <UserPlus size={14} style={{ marginRight: 4 }} />
                        {recoveringId === lead.id ? "Recovering..." : "Recover"}
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" onClick={() => setPendingDeleteId(lead.id)} aria-label="Delete abandoned lead">
                      <Trash2 size={14} />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 12, gap: 8, flexWrap: "wrap" }}>
          <Button variant="ghost" size="sm" onClick={() => { setShowConverted(!showConverted); setPage(0); }}>
            {showConverted ? "Hide converted" : "Show converted"}
          </Button>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 13, color: "var(--text-muted)" }}>
              Page {page + 1} of {totalPages} · {total} total
            </span>
            <Button variant="outline" size="sm" disabled={page === 0 || loading} onClick={() => setPage(page - 1)}>
              Previous
            </Button>
            <Button variant="outline" size="sm" disabled={page + 1 >= totalPages || loading} onClick={() => setPage(page + 1)}>
              Next
            </Button>
          </div>
        </div>
      </CardContent>
      <ConfirmDialog
        open={pendingDeleteId !== null}
        onOpenChange={(open) => { if (!open) setPendingDeleteId(null); }}
        title="Delete abandoned lead"
        message="Delete this abandoned lead? This cannot be undone."
        onConfirm={() => { if (pendingDeleteId) void handleDelete(pendingDeleteId); }}
      />
    </Card>
  );
}
