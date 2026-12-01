import { NavigationError } from '@angular/router';

/**
 * Après un redéploiement, les fichiers JavaScript des modules chargés à la demande
 * changent de nom. Un onglet ouvert avant le déploiement réclame alors un ancien
 * fichier (404) et la navigation échoue sans aucun message : le module « ne s'ouvre plus ».
 * On recharge la page une seule fois vers l'URL demandée pour récupérer la nouvelle version.
 */
const RELOAD_FLAG_KEY = 'trx-chunk-reload-at';
const RELOAD_COOLDOWN_MS = 30_000;

const CHUNK_ERROR_PATTERN =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Loading chunk [\w-]+ failed|ChunkLoadError/i;

export const isChunkLoadError = (error: unknown): boolean => {
  if (!error) return false;
  const name = (error as { name?: unknown }).name;
  const message = error instanceof Error ? error.message : String((error as { message?: unknown }).message ?? error);
  return name === 'ChunkLoadError' || CHUNK_ERROR_PATTERN.test(message);
};

export interface ChunkReloadEnvironment {
  now: () => number;
  readFlag: () => string | null;
  writeFlag: (value: string) => void;
  assign: (url: string) => void;
}

const browserEnvironment = (): ChunkReloadEnvironment | null => {
  if (typeof window === 'undefined') return null;
  return {
    now: () => Date.now(),
    readFlag: () => {
      try {
        return window.sessionStorage.getItem(RELOAD_FLAG_KEY);
      } catch {
        return null;
      }
    },
    writeFlag: (value) => {
      try {
        window.sessionStorage.setItem(RELOAD_FLAG_KEY, value);
      } catch {
        // Stockage indisponible : le rechargement reste possible.
      }
    },
    assign: (url) => window.location.assign(url),
  };
};

/**
 * Recharge la page si l'erreur est un échec de chargement de module.
 * Retourne true si un rechargement a été déclenché.
 * Un délai de garde évite toute boucle de rechargement si le fichier reste introuvable.
 */
export const reloadOnChunkLoadError = (
  event: NavigationError,
  env: ChunkReloadEnvironment | null = browserEnvironment()
): boolean => {
  if (!env || !isChunkLoadError(event.error)) return false;

  const lastReload = Number(env.readFlag() || 0);
  const now = env.now();
  if (Number.isFinite(lastReload) && now - lastReload < RELOAD_COOLDOWN_MS) {
    console.error('Échec répété du chargement d’un module après rechargement :', event.error);
    return false;
  }

  env.writeFlag(String(now));
  env.assign(event.url);
  return true;
};
