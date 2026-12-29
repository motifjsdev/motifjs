import { Application, Component, RouterView, errorHandler } from '@motifx/core';

const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
const waitFor = async (cond: () => boolean, timeout = 2000) => {
    const start = Date.now();
    while (!cond()) {
        if (Date.now() - start > timeout) throw new Error('waitFor timeout');
        await new Promise(r => setTimeout(r, 5));
    }
};

const created: string[] = [];

class Page extends Component {
    constructor(name: string) {
        super('section');
        (this.element as HTMLElement).dataset.page = name;
        created.push(name);
    }
}

class Shell extends Component {
    constructor() {
        super('main');
        (this.element as HTMLElement).dataset.page = 'shell';
        created.push('shell');
        this.controls.add(new RouterView({}));
    }
}

const page = (name: string) => () => new Page(name);
const shown = (host: HTMLElement) => Array.from(host.querySelectorAll('[data-page]')).map(e => (e as HTMLElement).dataset.page);

const LIMIT = 10;
const RUNAWAY = 200;

describe('a guard that keeps redirecting', () => {
    let app: Application;
    let host: HTMLElement;
    let calls: string[];
    let changes: string[];
    let reports: any[];
    let guard: (path: string) => string | false | undefined | Promise<string | undefined>;
    let stopListening: () => void;

    const start = async (at: string, routes: any[], options: any = {}) => {
        window.history.replaceState(null, '', at);
        app = Application.CreateBuilder().build();
        app.useLogging(false);
        app.useRouter({ routes, mode: 'history', fallbacks: { error: page('error') }, ...options });
        app.onRouterChanged((e: any) => { changes.push(e.uri); });
        app.useGuard(async ({ to }, next) => {
            calls.push(to.path);
            if (calls.length > RUNAWAY) return next(false);
            next(await guard(to.path));
        });
        app.run(host);
        await tick(20);
        calls = [];
        changes = [];
        reports = [];
        created.length = 0;
    };

    const loops = () => reports.filter(e => e.code === 'MJX303');
    const routes = () => ['home', 'a', 'b', 'login', 'list'].map(name => ({ path: '/' + name, control: page(name) }));

    beforeEach(() => {
        host = document.createElement('div');
        document.body.appendChild(host);
        calls = [];
        changes = [];
        reports = [];
        guard = () => undefined;
        const listener = (error: any) => { reports.push(error); };
        const off: any = errorHandler.addListener(listener);
        stopListening = typeof off === 'function' ? off : () => (errorHandler as any).removeListener?.(listener);
    });

    afterEach(async () => {
        stopListening();
        await app.dispose();
        app.useLogging(true);
        host.remove();
    });

    test('redirecting to its own address is cancelled and reported once', async () => {
        await start('/home', routes());
        guard = path => path === '/login' ? '/login' : undefined;
        const result: any = await app.navigate('/login');
        expect(result).toEqual({ ok: false, cancelled: true, reason: 'guard' });
        expect(calls.length).toBe(LIMIT + 1);
        expect(loops().length).toBe(1);
        expect(loops()[0].message).toContain('/login → /login');
        expect(shown(host)).toEqual(['home']);
        expect(app.router.uri).toBe('/home');
        expect(window.location.pathname).toBe('/home');
        expect(created).toEqual([]);
        expect(changes).toEqual([]);
    });

    test('two addresses redirecting to each other are cancelled', async () => {
        await start('/home', routes());
        guard = path => path === '/a' ? '/b' : path === '/b' ? '/a' : undefined;
        const result: any = await app.navigate('/a');
        expect(result.reason).toBe('guard');
        expect(loops().length).toBe(1);
        expect(loops()[0].message).toContain('/a → /b → /a');
        expect(shown(host)).toEqual(['home']);
    });

    test('a query that grows on every redirect is cancelled', async () => {
        await start('/home', routes());
        guard = path => path === '/home' ? undefined : '/login?return=' + encodeURIComponent(path);
        const result: any = await app.navigate('/a');
        expect(result.reason).toBe('guard');
        expect(calls.length).toBe(LIMIT + 1);
        expect(shown(host)).toEqual(['home']);
    });

    test('a route redirect and a guard sending to each other are cancelled', async () => {
        await start('/home', [...routes(), { path: '/start', redirect: '/a' }]);
        guard = path => path === '/a' ? '/start' : undefined;
        const result: any = await app.navigate('/start');
        expect(result.reason).toBe('guard');
        expect(loops().length).toBe(1);
        expect(shown(host)).toEqual(['home']);
    });

    test('a guarded layout is not shown', async () => {
        await start('/home', [...routes(), { path: '/admin', control: () => new Shell(), childs: [{ path: '/users', control: page('users') }] }]);
        guard = path => path.startsWith('/admin') ? '/admin/users' : undefined;
        const result: any = await app.navigate('/admin/users');
        expect(result.reason).toBe('guard');
        expect(created).toEqual([]);
        expect(shown(host)).toEqual(['home']);
    });

    test('the startup navigation ends and the next navigation works', async () => {
        guard = path => path === '/login' ? '/login' : undefined;
        window.history.replaceState(null, '', '/login');
        app = Application.CreateBuilder().build();
        app.useLogging(false);
        app.useRouter({ routes: routes(), mode: 'history' });
        app.useGuard(({ to }, next) => { calls.push(to.path); next(calls.length > RUNAWAY ? false : guard(to.path) as any); });
        app.run(host);
        await waitFor(() => loops().length > 0);
        expect(calls.length).toBe(LIMIT + 1);
        expect(shown(host)).toEqual([]);
        await app.navigate('/home');
        expect(shown(host)).toEqual(['home']);
        expect(app.router.uri).toBe('/home');
        expect(window.location.pathname).toBe('/home');
    });

    test('a loop on the back button puts the address back', async () => {
        await start('/a', routes());
        await app.navigate('/b');
        guard = path => path === '/a' ? '/login' : path === '/login' ? '/a' : undefined;
        window.history.back();
        await waitFor(() => loops().length > 0);
        await waitFor(() => window.location.pathname === '/b');
        await tick(20);
        expect(shown(host)).toEqual(['b']);
        expect(app.router.uri).toBe('/b');
        expect(loops().length).toBe(1);
    });

    test('hash mode is cancelled too', async () => {
        await start('/#/home', routes(), { mode: 'hash' });
        guard = path => path === '/login' ? '/login' : undefined;
        const result: any = await app.navigate('/login');
        expect(result.reason).toBe('guard');
        expect(calls.length).toBe(LIMIT + 1);
        expect(window.location.hash).toBe('#/home');
    });

    test('exactly 10 redirects are allowed', async () => {
        await start('/home', [...routes(), { path: '/step/{n}', control: page('step') }]);
        guard = path => {
            const n = Number(path.split('/')[2]);
            return path.startsWith('/step/') && n < LIMIT ? '/step/' + (n + 1) : undefined;
        };
        const result: any = await app.navigate('/step/0');
        expect(result.ok).toBe(true);
        expect(app.router.uri).toBe('/step/10');
        expect(loops()).toEqual([]);
    });

    test('a guard may come back to the same path when its reason is gone', async () => {
        await start('/home', routes());
        let ready = false;
        guard = path => {
            if (path === '/list') return '/list?page=1';
            if (path === '/a' && !ready) { ready = true; return '/a'; }
            return undefined;
        };
        expect((await app.navigate('/list') as any).ok).toBe(true);
        expect(app.router.uri).toBe('/list?page=1');
        expect((await app.navigate('/a') as any).ok).toBe(true);
        expect(app.router.uri).toBe('/a');
        expect(loops()).toEqual([]);
    });

    test('the count starts again for every navigation', async () => {
        await start('/home', routes());
        guard = path => path === '/a' ? '/login' : undefined;
        for (let i = 0; i < 15; i++) {
            await app.navigate('/a');
            expect(app.router.uri).toBe('/login');
            await app.navigate('/home');
        }
        expect(loops()).toEqual([]);
    });

    test('a navigation started while another one is being redirected has its own count', async () => {
        await start('/home', [...routes(), { path: '/step/{n}', control: page('step') }]);
        guard = async path => {
            if (!path.startsWith('/step/')) return undefined;
            await tick(1);
            const n = Number(path.split('/')[2]);
            return n % 100 < 8 ? '/step/' + (n + 1) : undefined;
        };
        const first = app.navigate('/step/0');
        await tick(5);
        const second = app.navigate('/step/100');
        await Promise.all([first, second]);
        expect(app.router.uri).toBe('/step/108');
        expect(loops()).toEqual([]);
    });
});
