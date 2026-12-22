/*
 * Copyright (c) 2022-present New Relic Corporation. All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

const ORIGINAL_PROMISE = global.Promise;
const ORIGINAL_HERMES = global.HermesInternal;

/**
 * Loads a fresh copy of the module under test with the given
 * `promise/setimmediate/*` stand-ins, so each test controls which JS promise
 * implementation the agent would resolve.
 */
function loadTracker({ polyfill, rejectionTracking } = {}) {
  let mod;
  jest.isolateModules(() => {
    jest.doMock('promise/setimmediate/es6-extensions', () => polyfill);
    jest.doMock(
      'promise/setimmediate/rejection-tracking',
      () => rejectionTracking
    );
    mod = require('../promise-rejection-tracker');
  });
  return mod;
}

describe('promise-rejection-tracker', () => {
  beforeEach(() => {
    // The DEV fallback handler warns; keep test output clean.
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    global.Promise = ORIGINAL_PROMISE;
    global.HermesInternal = ORIGINAL_HERMES;
    jest.resetModules();
    jest.restoreAllMocks();
  });

  describe('when Hermes provides a native Promise', () => {
    let enable;

    beforeEach(() => {
      enable = jest.fn();
      global.HermesInternal = {
        hasPromise: () => true,
        enablePromiseRejectionTracker: enable,
      };
    });

    it('registers the tracker with Hermes and reports the hermes mode', () => {
      const { enableUnhandledRejectionTracking } = loadTracker();
      const onUnhandled = jest.fn();

      const mode = enableUnhandledRejectionTracking(onUnhandled);

      expect(mode).toBe('hermes');
      expect(enable).toHaveBeenCalledTimes(1);
      const options = enable.mock.calls[0][0];
      expect(options.allRejections).toBe(true);

      const error = new Error('boom');
      options.onUnhandled(7, error);
      expect(onUnhandled).toHaveBeenCalledWith(7, error);
    });

    it('does not replace the global Promise, so allSettled survives', () => {
      const { enableUnhandledRejectionTracking } = loadTracker();
      const promiseBefore = global.Promise;

      enableUnhandledRejectionTracking(jest.fn());

      expect(global.Promise).toBe(promiseBefore);
      expect(typeof global.Promise.allSettled).toBe('function');
    });

    it('does not require any JS promise implementation', () => {
      // With Hermes native Promise we must not even look at the hoisted
      // `promise` package, since that is where the wrong version came from.
      const polyfillFactory = jest.fn(() => ({}));
      let mod;
      jest.isolateModules(() => {
        jest.doMock('promise/setimmediate/es6-extensions', polyfillFactory);
        jest.doMock(
          'promise/setimmediate/rejection-tracking',
          () => ({ enable: jest.fn() })
        );
        mod = require('../promise-rejection-tracker');
      });

      mod.enableUnhandledRejectionTracking(jest.fn());

      expect(polyfillFactory).not.toHaveBeenCalled();
    });

    it('still forwards to the RN DEV handler when in __DEV__', () => {
      const rnOnUnhandled = jest.fn();
      let mod;
      jest.isolateModules(() => {
        jest.doMock(
          'react-native/Libraries/promiseRejectionTrackingOptions',
          () => ({ default: { allRejections: true, onUnhandled: rnOnUnhandled } })
        );
        mod = require('../promise-rejection-tracker');
      });
      const onUnhandled = jest.fn();
      const error = new Error('dev warning');

      mod.enableUnhandledRejectionTracking(onUnhandled);
      enable.mock.calls[0][0].onUnhandled(3, error);

      expect(onUnhandled).toHaveBeenCalledWith(3, error);
      expect(rnOnUnhandled).toHaveBeenCalledWith(3, error);
    });

    it('falls back to console.warn in __DEV__ when RN exposes no options', () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      let mod;
      jest.isolateModules(() => {
        jest.doMock(
          'react-native/Libraries/promiseRejectionTrackingOptions',
          () => {
            throw new Error('Cannot find module');
          }
        );
        mod = require('../promise-rejection-tracker');
      });

      mod.enableUnhandledRejectionTracking(jest.fn());
      enable.mock.calls[0][0].onUnhandled(4, new Error('legacy rn'));

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Possible Unhandled Promise Rejection (id: 4)')
      );
    });

    it('catches async rejections from the supplied tracker', async () => {
      // index.js passes an async tracker; if it rejected and we ignored the
      // returned promise it would become an unhandled rejection itself and
      // re-trigger the tracker.
      const { enableUnhandledRejectionTracking } = loadTracker();
      const rejection = Promise.reject(new Error('async tracker failed'));
      const onUnhandled = jest.fn(() => rejection);
      const unhandled = jest.fn();
      process.on('unhandledRejection', unhandled);

      enableUnhandledRejectionTracking(onUnhandled);
      enable.mock.calls[0][0].onUnhandled(1, new Error('x'));
      await new Promise((resolve) => setImmediate(resolve));

      process.removeListener('unhandledRejection', unhandled);
      expect(onUnhandled).toHaveBeenCalledTimes(1);
      expect(unhandled).not.toHaveBeenCalled();
    });

    it('does not invoke the DEV handler when __DEV__ is false', () => {
      const rnOnUnhandled = jest.fn();
      const originalDev = global.__DEV__;
      global.__DEV__ = false;
      try {
        let mod;
        jest.isolateModules(() => {
          jest.doMock(
            'react-native/Libraries/promiseRejectionTrackingOptions',
            () => ({ default: { allRejections: true, onUnhandled: rnOnUnhandled } })
          );
          mod = require('../promise-rejection-tracker');
        });
        const onUnhandled = jest.fn();
        const error = new Error('prod rejection');

        mod.enableUnhandledRejectionTracking(onUnhandled);
        enable.mock.calls[0][0].onUnhandled(5, error);

        expect(onUnhandled).toHaveBeenCalledWith(5, error);
        expect(rnOnUnhandled).not.toHaveBeenCalled();
        expect(console.warn).not.toHaveBeenCalled();
      } finally {
        global.__DEV__ = originalDev;
      }
    });

    it('swallows errors thrown by the supplied tracker', () => {
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      const { enableUnhandledRejectionTracking } = loadTracker();
      const onUnhandled = jest.fn(() => {
        throw new Error('tracker failed');
      });

      enableUnhandledRejectionTracking(onUnhandled);

      expect(() =>
        enable.mock.calls[0][0].onUnhandled(1, new Error('x'))
      ).not.toThrow();
    });
  });

  describe('when the engine has no native Promise (JSC / old Hermes)', () => {
    beforeEach(() => {
      global.HermesInternal = undefined;
    });

    it('enables tracking on the polyfill when it is the global Promise', () => {
      const polyfill = function PolyfillPromise() {};
      const rejectionTracking = { enable: jest.fn() };
      global.Promise = polyfill;
      const { enableUnhandledRejectionTracking } = loadTracker({
        polyfill,
        rejectionTracking,
      });
      const onUnhandled = jest.fn();

      const mode = enableUnhandledRejectionTracking(onUnhandled);

      expect(mode).toBe('polyfill');
      expect(rejectionTracking.enable).toHaveBeenCalledTimes(1);
      const options = rejectionTracking.enable.mock.calls[0][0];
      expect(options.allRejections).toBe(true);
      options.onUnhandled(2, new Error('boom'));
      expect(onUnhandled).toHaveBeenCalledWith(2, expect.any(Error));
    });

    it('never replaces the global Promise', () => {
      const polyfill = function PolyfillPromise() {};
      global.Promise = polyfill;
      const { enableUnhandledRejectionTracking } = loadTracker({
        polyfill,
        rejectionTracking: { enable: jest.fn() },
      });

      enableUnhandledRejectionTracking(jest.fn());

      expect(global.Promise).toBe(polyfill);
    });

    it('skips tracking when the resolvable promise is not the global one', () => {
      // Version-mismatch scenario: a hoisted promise@7.3.1 is a different
      // module instance than the one React Native installed globally, so
      // enabling tracking on it would be inert and replacing the global
      // would break Promise.allSettled.
      const globalPromise = function RNPromise() {};
      const hoistedPromise = function HoistedPromise() {};
      const rejectionTracking = { enable: jest.fn() };
      global.Promise = globalPromise;
      const { enableUnhandledRejectionTracking } = loadTracker({
        polyfill: hoistedPromise,
        rejectionTracking,
      });

      const mode = enableUnhandledRejectionTracking(jest.fn());

      expect(mode).toBe('none');
      expect(rejectionTracking.enable).not.toHaveBeenCalled();
      expect(global.Promise).toBe(globalPromise);
    });

    it('skips tracking when the promise package cannot be resolved', () => {
      global.Promise = function RNPromise() {};
      let mod;
      jest.isolateModules(() => {
        jest.doMock(
          'promise/setimmediate/es6-extensions',
          () => {
            throw new Error("Cannot find module 'promise/setimmediate/es6-extensions'");
          }
        );
        jest.doMock(
          'promise/setimmediate/rejection-tracking',
          () => ({ enable: jest.fn() })
        );
        mod = require('../promise-rejection-tracker');
      });

      expect(mod.enableUnhandledRejectionTracking(jest.fn())).toBe('none');
    });
  });

  describe('when Hermes reports no Promise support', () => {
    it('falls back to the polyfill path', () => {
      const polyfill = function PolyfillPromise() {};
      const rejectionTracking = { enable: jest.fn() };
      global.Promise = polyfill;
      global.HermesInternal = {
        hasPromise: () => false,
        enablePromiseRejectionTracker: jest.fn(),
      };
      const { enableUnhandledRejectionTracking } = loadTracker({
        polyfill,
        rejectionTracking,
      });

      expect(enableUnhandledRejectionTracking(jest.fn())).toBe('polyfill');
      expect(global.HermesInternal.enablePromiseRejectionTracker).not.toHaveBeenCalled();
    });

    it('falls back when enablePromiseRejectionTracker is missing', () => {
      const polyfill = function PolyfillPromise() {};
      global.Promise = polyfill;
      global.HermesInternal = { hasPromise: () => true };
      const { enableUnhandledRejectionTracking } = loadTracker({
        polyfill,
        rejectionTracking: { enable: jest.fn() },
      });

      expect(enableUnhandledRejectionTracking(jest.fn())).toBe('polyfill');
    });
  });
});
