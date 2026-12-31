/**
 * Copyright (c) 2022-present New Relic Corporation. All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

// noticeHttpTransaction takes epoch milliseconds (Date.now()), which do not fit in a Java int: both times
// would become Integer.MAX_VALUE and the reported duration 0. The mocked native module cannot show that,
// so this test reads the Java sources.
const fs = require('fs');
const path = require('path');

const srcDir = path.join(__dirname, '..', '..', 'android', 'src');

const sources = [
    ['old architecture module', 'oldarch/java/com/NewRelic/NRMModularAgentModule.java'],
    ['new architecture module', 'newarch/java/com/NewRelic/NRMModularAgentModule.java'],
    ['shared implementation', 'main/java/com/NewRelic/NRMModularAgentModuleImpl.java'],
];

describe('Android noticeHttpTransaction times', () => {
    it.each(sources)('are not narrowed to an int in the %s', (name, file) => {
        const java = fs.readFileSync(path.join(srcDir, file), 'utf8');
        const method = /public void noticeHttpTransaction\([^}]*\}/.exec(java);
        expect(method).not.toBeNull();
        expect(method[0]).toMatch(/double startTime,\s*double endTime/);
        expect(method[0]).not.toMatch(/\(int\)\s*(startTime|endTime)/);
    });
});
