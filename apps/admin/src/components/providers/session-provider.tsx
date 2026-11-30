"use client";

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
} from "react";

interface SessionUser {
  id: string;
  email: string;
  name?: string;
  image?: string;
}

interface Session {
  user: SessionUser;
}

interface SessionContextValue {
  session: Session | null;
  isLoading: boolean;
  refresh: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const refresh = useCallback(async () => {
    // One attempt: returns true when the answer is definitive (a
    // session, or a definitive "no session"), false when the request
    // failed in a way worth retrying.
    const attempt = async (): Promise<boolean> => {
      try {
        const res = await fetch("/api/auth/get-session");
        if (res.ok) {
          const data = await res.json();
          setSession(data?.user ? { user: data.user } : null);
          return true;
        }
        // 5xx is transient: the admin proxy answers 502 "Hono API
        // unreachable" when the worker is cold (Neon wake), so retry.
        // Anything else (e.g. 401 for a bad cookie) is definitive.
        if (res.status >= 500) return false;
        setSession(null);
        return true;
      } catch {
        // Network error / abort — transient, retry.
        return false;
      }
    };

    const definitive = await attempt();
    setIsLoading(false);
    if (definitive) return;
    // Transient failure (cold worker): retry in the background — the
    // shell is already rendered, so a later success just pops the
    // avatar in instead of leaving the header userless until a manual
    // reload. Two retries, ~1s then ~2s apart.
    for (const delay of [1000, 2000]) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (await attempt()) return;
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return (
    <SessionContext.Provider value={{ session, isLoading, refresh }}>
      {children}
    </SessionContext.Provider>
  );
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used within SessionProvider");
  return ctx;
}
