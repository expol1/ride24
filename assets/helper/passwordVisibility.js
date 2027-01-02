/* Local, opt-in password visibility. No storage, network, or authentication changes. */
(() => {
    'use strict';
    if (window.Ride24PasswordVisibility) return;

    const fields = new Map();
    const labels = {
        pl: ['Pokaż hasło', 'Ukryj hasło'],
        en: ['Show password', 'Hide password'],
        es: ['Mostrar contraseña', 'Ocultar contraseña'],
        el: ['Εμφάνιση κωδικού', 'Απόκρυψη κωδικού'],
        it: ['Mostra password', 'Nascondi password'],
        de: ['Passwort anzeigen', 'Passwort ausblenden'],
        ru: ['Показать пароль', 'Скрыть пароль'],
        fr: ['Afficher le mot de passe', 'Masquer le mot de passe']
    };
    const eye = '<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
    const eyeOff = '<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.3 5.4A10.7 10.7 0 0 1 12 5c6.4 0 10 7 10 7a15 15 0 0 1-3 3.8M6.5 6.5C3.6 8.5 2 12 2 12s3.6 7 10 7a10.7 10.7 0 0 0 4.5-1"/></svg>';

    function update(input, button, visible) {
        const lang = (document.documentElement.lang || 'en').toLowerCase().split(/[-_]/)[0];
        const copy = labels[lang] || labels.en;
        button.setAttribute('aria-label', copy[0]);
        button.setAttribute('aria-pressed', String(visible));
        button.title = copy[visible ? 1 : 0];
        button.innerHTML = visible ? eyeOff : eye;
    }

    function setVisibility(input, button, visible) {
        if ((input.type === 'text') !== visible) {
            input.type = visible ? 'text' : 'password';
        }
        update(input, button, visible);
    }

    function mask(scope = document) {
        for (const [input, button] of fields) {
            if (scope.contains(input) && input.type === 'text') setVisibility(input, button, false);
        }
    }

    function init() {
        document.querySelectorAll('.r24-password-field > input[data-r24-password]').forEach(input => {
            if (!input.id || input.type !== 'password' || fields.has(input)) return;
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'r24-password-toggle';
            button.setAttribute('aria-controls', input.id);
            update(input, button, false);
            button.addEventListener('click', () => {
                if (!input.disabled) setVisibility(input, button, input.type === 'password');
            });
            input.parentElement.append(button);
            input.parentElement.classList.add('r24-password-ready');
            fields.set(input, button);
        });

        const observer = new MutationObserver(records => {
            for (const {target} of records) {
                if (target === document.documentElement) {
                    for (const [input, button] of fields) update(input, button, input.type === 'text');
                } else {
                    // Mask when an explicitly marked dialog/section changes state.
                    mask(target);
                }
            }
        });
        observer.observe(document.documentElement, {attributes: true, attributeFilter: ['lang']});
        document.querySelectorAll('[data-r24-password-scope]').forEach(scope => {
            observer.observe(scope, {attributes: true, attributeFilter: ['style', 'class', 'hidden', 'aria-hidden']});
        });
        document.addEventListener('visibilitychange', () => { if (document.hidden) mask(); });
        window.addEventListener('pagehide', () => mask());
    }

    window.Ride24PasswordVisibility = {mask};
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, {once: true});
    } else {
        init();
    }
})();
