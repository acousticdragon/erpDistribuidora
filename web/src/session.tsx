import { createContext, useContext } from 'react';
export type Me = { id: string; username: string; fullName: string; permissions: string[]; branchIds: string[] };
export const SessionCtx = createContext<{ me: Me; can: (...p: string[]) => boolean; logout: () => void } | null>(null);
export const useSession = () => { const s = useContext(SessionCtx); if (!s) throw new Error('Sin sesión'); return s; };
