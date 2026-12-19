// Shared helpers for the leads sub-routers (items.ts, notes.ts).
// Moved verbatim from routes/admin/leads.ts — behavior unchanged.
// logActivity lives in lib/side-effects.ts (shared with the public
// lead path since Batch A).

export type Env = {
  Bindings: {
    DATABASE_URL?: string;
    BETTER_AUTH_SECRET?: string;
  };
};

export function errorMessage(err: unknown, fallback: string): string {
  // Never return a DB/driver error to the client: Neon wraps a failed
  // query as "Failed query: <SQL>\nparams: <values>", so returning
  // err.message leaks table/column names and submitted values.
  console.error("[Admin Leads API] Error:", err);
  return fallback;
}


