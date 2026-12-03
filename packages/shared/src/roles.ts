export const ROLES = ['admin', 'manager', 'agent'] as const;
export type Role = (typeof ROLES)[number];

const RANK: Record<Role, number> = { agent: 0, manager: 1, admin: 2 };

/** Each role can do everything the roles below it can. */
export const hasRole = (role: Role, needed: Role): boolean => RANK[role] >= RANK[needed];
