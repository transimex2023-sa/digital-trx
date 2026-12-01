import { describe, it, expect } from 'vitest';
import {
  checkRoleGrant,
  checkSelfUpdate,
  checkTargetAccount,
  validateCollaboratorUpdatePayload,
} from './collaborators.guards';

describe('collaborators.guards', () => {
  it('interdit à un non-administrateur d’attribuer le rôle admin', () => {
    expect(checkRoleGrant('manager', 'admin')?.status).toBe(403);
    expect(checkRoleGrant('manager', 'ADMIN')?.status).toBe(403);
    expect(checkRoleGrant(undefined, 'admin')?.status).toBe(403);
    expect(checkRoleGrant('manager', 'caissiere')).toBeNull();
    expect(checkRoleGrant('admin', 'admin')).toBeNull();
  });

  it('protège les comptes administrateurs contre les non-administrateurs', () => {
    expect(checkTargetAccount('manager', 'admin', 'modifier')?.status).toBe(403);
    expect(checkTargetAccount('manager', 'admin', 'supprimer')?.status).toBe(403);
    expect(checkTargetAccount('manager', 'employe', 'modifier')).toBeNull();
    expect(checkTargetAccount('admin', 'admin', 'supprimer')).toBeNull();
  });

  it('interdit de modifier son propre rôle ou statut', () => {
    expect(checkSelfUpdate('u1', 'u1', { role: 'admin' })?.status).toBe(403);
    expect(checkSelfUpdate('u1', 'u1', { isActive: true })?.status).toBe(403);
    expect(checkSelfUpdate('u1', 'u1', {})).toBeNull();
    expect(checkSelfUpdate('u1', 'u2', { role: 'manager' })).toBeNull();
  });

  it('valide les types du payload de mise à jour', () => {
    expect(validateCollaboratorUpdatePayload({ isActive: 'false' })?.status).toBe(400);
    expect(validateCollaboratorUpdatePayload({ firstName: 'x'.repeat(101) })?.status).toBe(400);
    expect(validateCollaboratorUpdatePayload({ role: ['admin'] })?.status).toBe(400);
    expect(validateCollaboratorUpdatePayload({ firstName: 'Awa', isActive: false, role: 'manager' })).toBeNull();
  });
});
