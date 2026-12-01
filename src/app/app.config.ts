import {
  ApplicationConfig,
  LOCALE_ID,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter, withNavigationErrorHandler } from '@angular/router';
import { registerLocaleData } from '@angular/common';
import localeFr from '@angular/common/locales/fr';

import { routes } from './app.routes';
import { reloadOnChunkLoadError } from './core/utils/chunk-reload.util';

registerLocaleData(localeFr, 'fr-FR');
registerLocaleData(localeFr, 'fr');

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes, withNavigationErrorHandler((event) => {
      reloadOnChunkLoadError(event);
    })),
    { provide: LOCALE_ID, useValue: 'fr-FR' },
  ],
};

