/*
 * Login state: wraps Supabase Auth (email + password). Provided in App.tsx;
 * read with useAuth() by TeamContext, LoginPage, Header and others.
 * - `user` is the Supabase auth user. CRM roles do NOT live here: TeamContext maps
 *   the user to a team_members row and that row's role drives usePermissions.
 * - Without VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY, dev builds fall back to a
 *   fake local login stored in localStorage (any email/password works); production
 *   builds refuse to sign anyone in.
 * - signUp stores full_name and role in user_metadata. TeamContext ignores that
 *   role; usePermissions only falls back to it when there is no active member.
 */
import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { User, Session } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured } from '../lib/supabase';

interface AuthContextValue {
  user: User | null;
  session: Session | null;
  isLoading: boolean;
  signIn: (email: string, password: string) => Promise<{ user: User | null; session: Session | null }>;
  signUp: (email: string, password: string, fullName?: string, role?: string) => Promise<{ user: User | null; session: Session | null }>;
  signOut: () => Promise<void>;
  authError: string | null;
  clearError: () => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const LOCAL_AUTH_USER_KEY = 'crm_local_auth_user';

// The no-backend mock login is a development convenience only. In a production
// build a missing Supabase config must fail closed instead of letting anyone in.
const ALLOW_LOCAL_MOCK_AUTH = import.meta.env.DEV;
const MISSING_BACKEND_MESSAGE =
  'Authentication backend is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.';

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);

  const clearError = useCallback(() => {
    setAuthError(null);
  }, []);

  // Initialize session and listen to auth changes
  useEffect(() => {
    let isMounted = true;

    if (!isSupabaseConfigured || !supabase) {
      // Offline / Local development fallback (never in production builds)
      if (!ALLOW_LOCAL_MOCK_AUTH) {
        localStorage.removeItem(LOCAL_AUTH_USER_KEY);
        setAuthError(MISSING_BACKEND_MESSAGE);
        setIsLoading(false);
        return;
      }
      const savedLocalUser = localStorage.getItem(LOCAL_AUTH_USER_KEY);
      if (savedLocalUser) {
        try {
          const parsed = JSON.parse(savedLocalUser);
          setUser(parsed);
          setSession({ user: parsed } as unknown as Session);
        } catch {
          // ignore
        }
      }
      setIsLoading(false);
      return;
    }

    // 1. Get initial session
    supabase.auth
      .getSession()
      .then(({ data: { session: initSession }, error }) => {
        if (!isMounted) return;
        if (error) {
          console.warn('Error fetching Supabase session:', error.message);
        }
        setSession(initSession);
        setUser(initSession?.user ?? null);
      })
      .catch((err) => {
        if (isMounted) console.error('Supabase getSession failure:', err);
      })
      .finally(() => {
        if (isMounted) setIsLoading(false);
      });

    // 2. Listen to auth state transitions
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, currentSession) => {
      if (!isMounted) return;
      setSession(currentSession);
      setUser(currentSession?.user ?? null);
      setIsLoading(false);
    });

    return () => {
      isMounted = false;
      subscription.unsubscribe();
    };
  }, []);

  // Sign In with Email & Password
  const signIn = async (email: string, password: string) => {
    setAuthError(null);

    if (!isSupabaseConfigured || !supabase) {
      if (!ALLOW_LOCAL_MOCK_AUTH) {
        setAuthError(MISSING_BACKEND_MESSAGE);
        throw new Error(MISSING_BACKEND_MESSAGE);
      }
      // Local fallback mock user
      const mockId = 'local-user-' + email.replace(/[^a-zA-Z0-9]/g, '-');
      const mockUser = {
        id: mockId,
        email,
        user_metadata: { full_name: email.split('@')[0] },
      } as unknown as User;
      const mockSession = { user: mockUser } as unknown as Session;
      localStorage.setItem(LOCAL_AUTH_USER_KEY, JSON.stringify(mockUser));
      setUser(mockUser);
      setSession(mockSession);
      return { user: mockUser, session: mockSession };
    }

    const { data, error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password: password.trim(),
    });

    if (error) {
      setAuthError(error.message);
      throw error;
    }

    setUser(data.user);
    setSession(data.session);
    return data;
  };

  // Sign Up with Email & Password
  const signUp = async (email: string, password: string, fullName?: string, role?: string) => {
    setAuthError(null);

    if (!isSupabaseConfigured || !supabase) {
      if (!ALLOW_LOCAL_MOCK_AUTH) {
        setAuthError(MISSING_BACKEND_MESSAGE);
        throw new Error(MISSING_BACKEND_MESSAGE);
      }
      const mockId = 'local-user-' + email.replace(/[^a-zA-Z0-9]/g, '-');
      const mockUser = {
        id: mockId,
        email,
        user_metadata: { full_name: fullName, role },
      } as unknown as User;
      const mockSession = { user: mockUser } as unknown as Session;
      localStorage.setItem(LOCAL_AUTH_USER_KEY, JSON.stringify(mockUser));
      setUser(mockUser);
      setSession(mockSession);
      return { user: mockUser, session: mockSession };
    }

    const { data, error } = await supabase.auth.signUp({
      email: email.trim(),
      password: password.trim(),
      options: {
        data: {
          full_name: fullName || '',
          role: role || 'Sales Representative',
        },
      },
    });

    if (error) {
      setAuthError(error.message);
      throw error;
    }

    if (data.session) {
      setUser(data.user);
      setSession(data.session);
    }
    return data;
  };

  // Sign Out
  const signOut = async () => {
    setAuthError(null);
    if (isSupabaseConfigured && supabase) {
      await supabase.auth.signOut();
    }
    localStorage.removeItem(LOCAL_AUTH_USER_KEY);
    setUser(null);
    setSession(null);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        isLoading,
        signIn,
        signUp,
        signOut,
        authError,
        clearError,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

/** Current Supabase login plus signIn/signUp/signOut. Throws outside AuthProvider. */
export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
