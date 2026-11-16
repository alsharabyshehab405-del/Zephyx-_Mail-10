import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { resetAuthRequests, type User } from "@workspace/api-client-react";
import { QueryClientProvider } from "@tanstack/react-query";
import { clearSessionQueries, createSessionQueryClient } from "@/lib/session-query-client";
import { clearBrowserCaches } from "@/lib/browser-cache";

interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  accessToken: string | null;
  login: (tokens: { accessToken: string; refreshToken: string }, user: User) => void;
  logout: () => Promise<void>;
  updateUser: (user: User) => void;
}

const AuthContext = createContext<AuthContextType | null>(null);

function readStoredUser(): User | null {
  try {
    const saved = localStorage.getItem("novamail-user");
    return saved ? (JSON.parse(saved) as User) : null;
  } catch {
    localStorage.removeItem("novamail-user");
    return null;
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(readStoredUser);
  const [accessToken, setAccessToken] = useState<string | null>(() =>
    localStorage.getItem("novamail-access"),
  );

  const [queryClient, setQueryClient] = useState(() => createSessionQueryClient(user?.id ?? null));
  const logoutPromise = useRef<Promise<void> | null>(null);

  const login = useCallback(
    (tokens: { accessToken: string; refreshToken: string }, nextUser: User) => {
      // cancelQueries cancels synchronously; old callbacks retain only this old client.
      void queryClient.cancelQueries();
      queryClient.clear();
      resetAuthRequests();
      setQueryClient(createSessionQueryClient(nextUser.id));
      setAccessToken(tokens.accessToken);
      setUser(nextUser);
      localStorage.setItem("novamail-access", tokens.accessToken);
      localStorage.setItem("novamail-refresh", tokens.refreshToken);
      localStorage.setItem("novamail-user", JSON.stringify(nextUser));
    },
    [queryClient],
  );

  const logout = useCallback((): Promise<void> => {
    if (logoutPromise.current) return logoutPromise.current;
    const cleanup = async () => {
      const cancelled = clearSessionQueries(queryClient);
      resetAuthRequests();
      await cancelled;
      localStorage.removeItem("novamail-access");
      localStorage.removeItem("novamail-refresh");
      localStorage.removeItem("novamail-user");
      sessionStorage.removeItem("novamail-access");
      try {
        await clearBrowserCaches();
      } finally {
        setQueryClient(createSessionQueryClient(null));
        setAccessToken(null);
        setUser(null);
      }
    };
    logoutPromise.current = cleanup().finally(() => { logoutPromise.current = null; });
    return logoutPromise.current;
  }, [queryClient]);

  const updateUser = useCallback((updatedUser: User) => {
    setUser(updatedUser);
    localStorage.setItem("novamail-user", JSON.stringify(updatedUser));
  }, []);

  useEffect(() => {
    const handleExpired = () => {
      void logout().then(() => {
        if (window.location.pathname !== "/login") window.location.assign("/login");
      });
    };
    const handleRefreshed = (event: Event) => {
      const detail = (event as CustomEvent<{ accessToken?: string; user?: User }>).detail;
      if (detail?.accessToken) setAccessToken(detail.accessToken);
      if (detail?.user) setUser(detail.user);
    };

    window.addEventListener("novamail-auth-expired", handleExpired);
    window.addEventListener("novamail-auth-refreshed", handleRefreshed);
    return () => {
      window.removeEventListener("novamail-auth-expired", handleExpired);
      window.removeEventListener("novamail-auth-refreshed", handleRefreshed);
    };
  }, [logout]);

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: Boolean(user && accessToken),
        accessToken,
        login,
        logout,
        updateUser,
      }}
    >
      <QueryClientProvider key={user?.id ?? "anonymous"} client={queryClient}>
        {children}
      </QueryClientProvider>
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
