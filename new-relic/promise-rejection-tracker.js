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

/**
 * Returns React Native's own tracking options (which surface the "Possible
 * unhandled promise rejection" warning in DEV), or undefined when this RN
 * version does not expose them.
 */
function getReactNativeDevOptions() {
  if (!__DEV__) {
    return undefined;
  }
  try {
    const options = require('react-native/Libraries/promiseRejectionTrackingOptions');
    return options && options.default ? options.default : options;
  } catch (e) {
    return undefined;
  }
}

function defaultDevWarning(id, error) {
  // eslint-disable-next-line no-console
  console.warn(`Possible Unhandled Promise Rejection (id: ${id}):\n${error}`);
}

/**
 * Builds the options object handed to the underlying tracker. `onUnhandled`
 * forwards to the agent's tracker, and in DEV also to React Native's own
 * warning so developers keep seeing unhandled rejections.
 */
function buildOptions(onUnhandled) {
  const rnOptions = getReactNativeDevOptions();
  const devHandler = __DEV__
    ? (rnOptions && rnOptions.onUnhandled) || defaultDevWarning
    : undefined;

  return {
    ...(rnOptions || {}),
    allRejections: true,
    onUnhandled: (id, error) => {
      // Agent instrumentation must never break the app's own rejection flow.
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
      if (devHandler) {
        try {
          devHandler(id, error);
        } catch (e) {
          LOG.debug(`unhandled promise rejection DEV handler failed: ${e}`);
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
    global.HermesInternal.enablePromiseRejectionTracker(
      buildOptions(onUnhandled)
    );
    return MODE_HERMES;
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
      LOG.debug(
        'unhandled promise rejection tracking skipped: global Promise is not the resolvable `promise` package'
      );
      return MODE_NONE;
    }

    tracking.enable(buildOptions(onUnhandled));
    return MODE_POLYFILL;
  } catch (e) {
    LOG.debug(`unhandled promise rejection tracking unavailable: ${e}`);
    return MODE_NONE;
  }
}
