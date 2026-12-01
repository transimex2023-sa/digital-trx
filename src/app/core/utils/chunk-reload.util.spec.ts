import { describe, expect, it, vi } from 'vitest';
import { NavigationError } from '@angular/router';
import { ChunkReloadEnvironment, isChunkLoadError, reloadOnChunkLoadError } from './chunk-reload.util';

const chunkError = new TypeError('Failed to fetch dynamically imported module: https://app/chunk-ABC123.js');

const createEnv = (flag: string | null, now = 100_000) => {
  const writeFlag = vi.fn<(value: string) => void>();
  const assign = vi.fn<(url: string) => void>();
  const env: ChunkReloadEnvironment = { now: () => now, readFlag: () => flag, writeFlag, assign };
  return Object.assign(env, { writeFlag, assign });
};

describe('chunk-reload.util', () => {
  it('reconnaît les erreurs de chargement de module des différents navigateurs', () => {
    expect(isChunkLoadError(chunkError)).toBe(true);
    expect(isChunkLoadError(new TypeError('error loading dynamically imported module'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError({ name: 'ChunkLoadError', message: 'x' })).toBe(true);
    expect(isChunkLoadError(new Error('Permission refusée'))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });

  it('recharge la page vers l’URL demandée lors d’un échec de chargement de module', () => {
    const env = createEnv(null);
    const reloaded = reloadOnChunkLoadError(new NavigationError(1, '/caisse', chunkError), env);
    expect(reloaded).toBe(true);
    expect(env.assign).toHaveBeenCalledWith('/caisse');
    expect(env.writeFlag).toHaveBeenCalledWith('100000');
  });

  it('ne recharge pas en boucle si un rechargement vient d’avoir lieu', () => {
    const env = createEnv('90000', 100_000);
    expect(reloadOnChunkLoadError(new NavigationError(1, '/caisse', chunkError), env)).toBe(false);
    expect(env.assign).not.toHaveBeenCalled();
  });

  it('ignore les autres erreurs de navigation', () => {
    const env = createEnv(null);
    expect(reloadOnChunkLoadError(new NavigationError(1, '/caisse', new Error('autre')), env)).toBe(false);
    expect(env.assign).not.toHaveBeenCalled();
  });
});
