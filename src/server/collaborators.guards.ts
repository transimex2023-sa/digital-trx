import type { SupabaseClient } from '@supabase/supabase-js';
import { CANONICAL_ACCESS_ROLE_KEYS } from './access-role-sync';
import { normalizeUserRole } from '../app/core/utils/role.utils';

/**
 * Garde-fous anti-escalade de privilèges pour la gestion des collaborateurs.
 *
 * Les permissions users.create / users.update / users.delete peuvent être déléguées
 * à des rôles non administrateurs. Elles ne doivent jamais permettre :
 * - d'attribuer le rôle administrateur (seul un administrateur le peut) ;
 * - de modifier ou supprimer le compte d'un administrateur sans être administrateur ;
 * - de modifier son propre rôle ou son propre statut d'activation.
 */

export const PRIVILEGED_ROLE = 'admin';

export interface GuardFailure {
  status: number;
  error: string;
}

export const isPrivilegedRole = (role: unknown): boolean =>
  typeof role === 'string' && role.trim().toLowerCase() === PRIVILEGED_ROLE;

export const checkRoleGrant = (actorRole: string | undefined, targetRole: string): GuardFailure | null => {
  if (isPrivilegedRole(targetRole) && !isPrivilegedRole(actorRole)) {
    return { status: 403, error: 'Seul un administrateur peut attribuer le rôle administrateur.' };
  }
  return null;
};

export const checkTargetAccount = (
  actorRole: string | undefined,
  targetCurrentRole: string | null | undefined,
  action: 'modifier' | 'supprimer'
): GuardFailure | null => {
  if (isPrivilegedRole(targetCurrentRole) && !isPrivilegedRole(actorRole)) {
    return { status: 403, error: `Seul un administrateur peut ${action} le compte d’un administrateur.` };
  }
  return null;
};

export const checkSelfUpdate = (
  actorId: string | null | undefined,
  targetId: string,
  changes: { role?: unknown; isActive?: unknown }
): GuardFailure | null => {
  if (!actorId || actorId !== targetId) return null;
  if (changes.role !== undefined || changes.isActive !== undefined) {
    return { status: 403, error: 'Vous ne pouvez pas modifier votre propre rôle ni votre propre statut d’activation.' };
  }
  return null;
};

/**
 * Valide qu'un rôle demandé est un rôle canonique ou un rôle d'accès actif.
 * Retourne la clé normalisée, ou null si le rôle est inconnu.
 */
export const resolveAssignableRole = async (
  adminClient: SupabaseClient,
  rawRole: unknown
): Promise<string | null> => {
  if (typeof rawRole !== 'string') return null;
  if (!rawRole.trim() || rawRole.length > 64) return null;
  // Normalise les alias historiques (caissier → caissiere, accountant → comptable…).
  const roleKey = String(normalizeUserRole(rawRole));
  if ((CANONICAL_ACCESS_ROLE_KEYS as readonly string[]).includes(roleKey)) return roleKey;

  const { data, error } = await adminClient
    .from('access_roles')
    .select('role_key')
    .eq('role_key', roleKey)
    .eq('is_active', true)
    .maybeSingle();
  if (error || !data) return null;
  return String(data.role_key);
};

/** Lit le rôle actuel d'un compte (profil + rôles d'accès actifs). */
export const loadTargetRoles = async (
  adminClient: SupabaseClient,
  userId: string
): Promise<{ exists: boolean; roles: string[] }> => {
  const [profileResult, assignmentsResult] = await Promise.all([
    adminClient.from('profiles').select('role').eq('id', userId).maybeSingle(),
    adminClient
      .from('access_user_roles')
      .select('access_roles!inner(role_key)')
      .eq('user_id', userId),
  ]);
  if (profileResult.error) throw new Error(profileResult.error.message);
  if (assignmentsResult.error) throw new Error(assignmentsResult.error.message);

  const roles = new Set<string>();
  if (profileResult.data?.role) roles.add(String(profileResult.data.role).toLowerCase());
  for (const row of (assignmentsResult.data || []) as { access_roles: { role_key: string } | { role_key: string }[] | null }[]) {
    const accessRoles = Array.isArray(row.access_roles) ? row.access_roles : [row.access_roles];
    for (const accessRole of accessRoles) {
      if (accessRole?.role_key) roles.add(accessRole.role_key.toLowerCase());
    }
  }
  return { exists: Boolean(profileResult.data), roles: Array.from(roles) };
};

const OPTIONAL_TEXT_LIMITS: Record<string, number> = {
  firstName: 100,
  lastName: 100,
  department: 150,
  phone: 40,
};

export const validateCollaboratorUpdatePayload = (body: Record<string, unknown>): GuardFailure | null => {
  for (const [field, maxLength] of Object.entries(OPTIONAL_TEXT_LIMITS)) {
    const value = body[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string' || value.length > maxLength) {
      return { status: 400, error: `Le champ ${field} est invalide (texte de ${maxLength} caractères maximum).` };
    }
  }
  if (body['isActive'] !== undefined && typeof body['isActive'] !== 'boolean') {
    return { status: 400, error: 'Le champ isActive doit être un booléen.' };
  }
  if (body['role'] !== undefined && typeof body['role'] !== 'string') {
    return { status: 400, error: 'Le rôle est invalide.' };
  }
  return null;
};
