import { Application, Component, RouterView } from '@motifx/core';
import { trackRouter } from '../helpers/router-traversal';

const built: string[] = [];

class Page extends Component {
    constructor(name: string) {
        super('section');
        built.push(name);
        (this.element as HTMLElement).dataset.page = name;
    }
}

class Shell extends Component {
    constructor(name: string) {
        super('main');
        built.push(name);
        (this.element as HTMLElement).dataset.page = name;
        this.controls.add(new RouterView({}));
    }
}

const page = (name: string) => () => new Page(name);
const shell = (name: string) => () => new Shell(name);

const routes = (): any[] => [
    { path: '/', control: page('home') },
    { path: '/login', control: page('login') },
    { path: '/gone', redirect: '/admin/nope' },
    {
        path: '/admin', control: shell('admin'), meta: { auth: true, area: 'admin' }, childs: [
            { path: '/', control: page('dashboard') },
            { path: '/users', control: page('users'), validate: () => false },
            { path: '/teams/{team}', control: shell('team'), meta: { area: 'team' }, childs: [{ path: '/', control: page('members') }] },
        ]
    },
    { path: '/shop', control: shell('shop'), childs: [{ path: '/', control: page('products') }] },
    { path: '/closed', control: shell('closed'), meta: { auth: true }, validate: () => false, childs: [{ path: '/', control: page('inside') }] },
];

describe('guards on an address that matches no route', () => {
    let app: Application;
    let host: HTMLElement;
    let nav: ReturnType<typeof trackRouter>;
    let seen: any[];
    let signedIn: boolean;

    const start = async (at: string, options: any = {}, before?: () => void) => {
        window.history.replaceState(null, '', options.mode === 'hash' ? '/#' + at : at);
        app = Application.CreateBuilder().build();
        app.useRouter({ routes: routes(), fallbacks: { notFound: page('missing') }, ...options });
        nav = trackRouter(app);
        app.useGuard(({ to }, next) => {
            seen.push({ path: to.path, meta: to.meta, params: to.params });
            next(to.meta?.auth && !signedIn ? '/login' : undefined);
        });
        before?.();
        app.run(host);
        await nav.idle();
    };
    const shown = () => Array.from(host.querySelectorAll<HTMLElement>('[data-page]')).map(e => e.dataset.page);

    beforeEach(() => {
        host = document.createElement('div');
        document.body.appendChild(host);
        built.length = 0;
        seen = [];
        signedIn = false;
    });

    afterEach(async () => {
        await nav.idle();
        await app.dispose();
        host.remove();
        window.history.replaceState(null, '', '/');
    });

    test.each(['history', 'hash'])('a protected layout is not opened by an unknown address on startup (%s)', async mode => {
        await start('/admin/nope', { mode });
        expect(shown()).toEqual(['login']);
        expect(built).toEqual(['login']);
        expect(app.router.uri).toBe('/login');
    });

    test.each(['/admin/nope', '/ADMIN/nope', '/admin/nope?x=1#a', '/admin/nope/', '/admin/teams/7/nope', '/admin/users'])('a protected layout is not opened by navigating to %s', async uri => {
        await start('/');
        await app.navigate(uri);
        expect(shown()).toEqual(['login']);
        expect(built).toEqual(['home', 'login']);
    });

    test('a redirect to an unknown address is guarded with the layout of its target', async () => {
        await start('/');
        await app.navigate('/gone');
        expect(shown()).toEqual(['login']);
        expect(built).not.toContain('admin');
    });

    test('going back to an unknown address is guarded', async () => {
        signedIn = true;
        await start('/admin/nope');
        await app.navigate('/shop');
        signedIn = false;
        await nav.traverse(() => window.history.back());
        expect(shown()).toEqual(['login']);
    });

    test('a signed-in user sees the not-found page inside the layout', async () => {
        signedIn = true;
        await start('/admin/nope');
        expect(shown()).toEqual(['admin', 'missing']);
        expect(app.router.ok).toBe(false);
    });

    test('the guard, onLeave and onRouterChanged receive the same meta and params', async () => {
        signedIn = true;
        const left: any[] = [], changed: any[] = [];
        await start('/', { hooks: { onLeave: ({ to }: any) => { left.push({ path: to.path, meta: to.meta, params: to.params }); } } },
            () => app.onRouterChanged(e => { changed.push({ path: e.uri, meta: e.meta, params: e.params }); }));
        await app.navigate('/admin/teams/7/nope');
        const expected = { path: '/admin/teams/7/nope', meta: { auth: true, area: 'team' }, params: { team: '7', path: '/admin/teams/7/nope' } };
        expect(seen[seen.length - 1]).toEqual(expected);
        expect(left[left.length - 1]).toEqual(expected);
        expect(changed[changed.length - 1]).toEqual(expected);
        expect(shown()).toEqual(['admin', 'team', 'missing']);
    });

    test('an unknown address outside a protected layout still shows the not-found page', async () => {
        await start('/');
        await app.navigate('/nope');
        expect(shown()).toEqual(['missing']);
        await app.navigate('/shop/nope');
        expect(shown()).toEqual(['shop', 'missing']);
        expect(seen.map(s => s.meta)).toEqual([{}, {}, {}]);
    });

    test('a layout refused by its own validate gives neither its meta nor its shell', async () => {
        await start('/');
        await app.navigate('/closed/nope');
        expect(seen[seen.length - 1].meta).toEqual({});
        expect(shown()).toEqual(['missing']);
    });

    test('the layout shown is the one the guard decided on', async () => {
        let open = false;
        const table = routes();
        table.push({ path: '/late', control: shell('late'), meta: { auth: true }, validate: () => open, childs: [{ path: '/', control: page('inside') }] });
        await start('/', { routes: table });
        app.useGuard(async (_, next) => { open = true; await Promise.resolve(); next(); });
        await app.navigate('/late/nope');
        expect(shown()).toEqual(['missing']);
    });

    test('a guard that cancels keeps the page and the address', async () => {
        await start('/');
        app.useGuard(({ to }, next) => next(to.params?.path ? false : undefined));
        const result = await app.navigate('/shop/nope');
        expect(result).toMatchObject({ cancelled: true, reason: 'guard' });
        expect(shown()).toEqual(['home']);
        expect(window.location.pathname).toBe('/');
    });

    test('a parameter route that answers an unknown address gives the meta of its chain', async () => {
        await start('/', {
            routes: [
                { path: '/', control: page('home') },
                { path: '/login', control: page('login') },
                { path: '/', control: shell('private'), meta: { auth: true }, childs: [{ path: '/{slug}', control: page('entry'), meta: { kind: 'entry' } }] },
            ]
        });
        await app.navigate('/a/b');
        expect(seen.find(s => s.path === '/a/b').meta).toEqual({ auth: true, kind: 'entry' });
        expect(shown()).toEqual(['login']);
        expect(built).not.toContain('private');
    });
});
