/*
 * Copyright (c) 2022-present New Relic Corporation. All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { LOG } from './nr-logger';

/**
 * Unhandled promise rejection tracking.
 *
 * This deliberately never replaces the global `Promise`. The previously used
 * `react-native-promise-rejection-utils` did (via `polyfillGlobal`), which
 * swapped Hermes' native Promise - or React Native's own polyfill - for
 * whatever `promise` version happened to be hoisted in the app's
 * node_modules. When that was an old version (e.g. 7.3.1) features such as
 * `Promise.allSettled` disappeared from the whole app.
 *
 * Instead we hook into the Promise implementation that is already installed:
 *  - Hermes with a native Promise: `HermesInternal.enablePromiseRejectionTracker`.
 *  - JS polyfilled Promise (JSC, or Hermes on RN versions without a native
 *    Promise): the `promise` package's rejection tracking, but only when it is
 *    provably the same implementation as the global `Promise`.
 */

export const MODE_HERMES = 'hermes';
export const MODE_POLYFILL = 'polyfill';
export const MODE_NONE = 'none';

function defaultDevWarning(id, error) {
  // eslint-disable-next-line no-console
  console.warn(`Possible Unhandled Promise Rejection (id: ${id}):\n${error}`);
}

/**
 * Builds the options object handed to the underlying tracker. `onUnhandled`
 * forwards to the agent's tracker and, in DEV, also warns, which is what the
 * previously used tracker did.
 *
 * React Native's own tracking options (`Libraries/promiseRejectionTrackingOptions`)
 * are deliberately not used: that file only exists in RN >= 0.64, and Metro
 * fails the whole build on a require it cannot resolve.
 */
function buildOptions(onUnhandled) {
  return {
    allRejections: true,
    onUnhandled: (id, error) => {
      // The tracker may be async (it is in index.js); a rejection from it must
      // be caught too, otherwise it becomes an unhandled rejection itself and
      // re-triggers this tracker.
      try {
        const result = onUnhandled(id, error);
        if (result && typeof result.then === 'function') {
          result.then(undefined, (e) => {
            LOG.debug(`unhandled promise rejection tracker failed: ${e}`);
          });
        }
      } catch (e) {
        LOG.debug(`unhandled promise rejection tracker failed: ${e}`);
      }
      if (__DEV__) {
        try {
          defaultDevWarning(id, error);
        } catch (e) {
          LOG.debug(`unhandled promise rejection DEV warning failed: ${e}`);
        }
      }
    },
  };
}

function hasNativeHermesPromiseTracker() {
  const hermes = global.HermesInternal;
  return Boolean(
    hermes &&
      typeof hermes.hasPromise === 'function' &&
      hermes.hasPromise() === true &&
      typeof hermes.enablePromiseRejectionTracker === 'function'
  );
}

/**
 * Starts reporting unhandled promise rejections to `onUnhandled(id, error)`.
 *
 * @param {(id: number, error: any) => void} onUnhandled
 * @returns {'hermes' | 'polyfill' | 'none'} which mechanism was used.
 */
export function enableUnhandledRejectionTracking(onUnhandled) {
  if (hasNativeHermesPromiseTracker()) {
    // Must never break startAgent(): if Hermes setup throws, the rest of the
    // agent (console capture, JSEngine attribute) still has to be set up.
    try {
      global.HermesInternal.enablePromiseRejectionTracker(
        buildOptions(onUnhandled)
      );
      return MODE_HERMES;
    } catch (e) {
      LOG.warn(`unhandled promise rejection tracking unavailable: ${e}`);
      return MODE_NONE;
    }
  }

  try {
    // Resolved lazily so engines with a native Promise never touch it.
    const polyfill = require('promise/setimmediate/es6-extensions');
    const tracking = require('promise/setimmediate/rejection-tracking');

    // Tracking hooks the internals of one specific `promise` module instance.
    // If the one we can resolve is not the global Promise (for example a
    // different version hoisted in node_modules), enabling it would be inert,
    // so leave everything alone.
    if (polyfill !== global.Promise) {
      LOG.warn(
        'unhandled promise rejection tracking skipped: global Promise is not the resolvable `promise` package'
      );
      return MODE_NONE;
    }

    tracking.enable(buildOptions(onUnhandled));
    return MODE_POLYFILL;
  } catch (e) {
    LOG.warn(`unhandled promise rejection tracking unavailable: ${e}`);
    return MODE_NONE;
  }
}
