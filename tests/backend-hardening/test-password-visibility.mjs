import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const helper = read('assets/helper/passwordVisibility.js');
const pages = {
    'index.html': ['auth-password', 'partner-password'],
    'results.html': ['auth-password'],
    'partner-dashboard.html': ['new-partner-pwd', 'confirm-partner-pwd', 'partnerEmailPassword'],
    'reset-password.html': ['password', 'passwordConfirm']
};

for (const [page, ids] of Object.entries(pages)) {
    test(page + ' password fields remain masked by default and toggle independently', async () => {
        const dom = new JSDOM(read(page), {url:'https://ride24.example/', runScripts:'outside-only'});
        try {
            const {window} = dom;
            const doc = window.document;
            window.eval(helper);
            if (doc.readyState === 'loading') await new Promise(resolve => doc.addEventListener('DOMContentLoaded', resolve, {once:true}));
            assert.equal(doc.querySelectorAll('.r24-password-toggle').length, ids.length);
            const buttons = [];
            for (const id of ids) {
                const input = doc.getElementById(id);
                const button = input.parentElement.querySelector('button');
                assert.equal(input.type, 'password');
                assert.equal(button.type, 'button');
                assert.equal(button.getAttribute('aria-controls'), id);
                input.value = 'Synthetic!42';
                button.click();
                assert.equal(input.type, 'text');
                assert.equal(input.value, 'Synthetic!42');
                assert.equal(button.getAttribute('aria-pressed'), 'true');
                for (const other of ids.filter(x => x !== id)) assert.equal(doc.getElementById(other).type,'password');
                button.click();
                assert.equal(input.type, 'password');
                assert.equal(input.value, 'Synthetic!42');
                assert.equal(button.getAttribute('aria-pressed'), 'false');
                buttons.push(button);
            }
            doc.documentElement.lang = 'en';
            await Promise.resolve();
            buttons[0].click();
            assert.equal(buttons[0].title, 'Hide password');
            doc.documentElement.lang = 'pl';
            await Promise.resolve();
            assert.equal(buttons[0].title, 'Ukryj hasło');
            const scope = doc.getElementById(ids[0]).closest('[data-r24-password-scope]');
            if (scope) {
                scope.style.display = 'flex';
                await Promise.resolve();
                if (doc.getElementById(ids[0]).type === 'password') buttons[0].click();
                scope.style.display = 'none';
                await Promise.resolve();
                assert.equal(doc.getElementById(ids[0]).type, 'password');
                buttons[0].click();
            }
            window.dispatchEvent(new window.Event('pagehide'));
            for (const id of ids) assert.equal(doc.getElementById(id).type,'password');
            assert.equal(doc.getElementById(ids[0]).value, 'Synthetic!42');
            window.eval(helper);
            assert.equal(doc.querySelectorAll('.r24-password-toggle').length, ids.length);
        } finally { dom.window.close(); }
    });
}
test('visibility helper neither stores nor transmits any credentials', () => {
    assert.doesNotMatch(helper, /(?:\bfetch\s*\(|XMLHttpRequest|localStorage|sessionStorage|\.value\b|\.auth\b)/);
});
