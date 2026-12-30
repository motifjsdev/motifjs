import { Application, Component, RouterLink, RouterView, motifComponent } from '@motifx/core';
import { trackRouter } from '../helpers/router-traversal';

class Page extends Component {
    static all: Page[] = [];
    constructor(public name: string) {
        super('section');
        (this.element as HTMLElement).dataset.page = name;
        Page.all.push(this);
    }
}

class Shell extends Component {
    constructor() {
        super('main');
        (this.element as HTMLElement).dataset.page = 'admin';
        this.controls.add(new RouterView({}));
    }
}

const page = (name: string) => () => new Page(name);

const routes = () => [
    { path: '/', control: page('home') },
    { path: '/login', control: page('login') },
    { path: '/about', control: page('about') },
    { path: '/Reports', control: page('reports') },
    { path: '/old', redirect: '/about' },
    { path: '/notes/{id}', control: page('note') },
    { path: '/tags/çay/{name?}', control: page('tag') },
    { path: '/files/v{version}/{path*}', control: page('files') },
    { path: '/only/{id(\\d+)}', control: page('only'), validate: (e: any) => e.params.id !== '0' },
    { path: '/admin', control: () => new Shell(), childs: [{ path: '/', control: page('dashboard') }, { path: '/users', control: page('users') }] },
];

describe('an address written in another letter case', () => {
    let app: Application;
    let host: HTMLElement;
    let nav: ReturnType<typeof trackRouter>;
    let seen: string[];

    const prepare = (mode: 'history' | 'hash', at: string, options: any = {}) => {
        window.history.replaceState(null, '', mode === 'hash' ? '/#' + at : at);
        app = Application.CreateBuilder().build();
        app.useRouter({ routes: routes(), mode, ...options });
        nav = trackRouter(app);
        seen = [];
    };
    const run = async (...content: any[]) => {
        app.run(host, ...content);
        await nav.idle();
    };
    const guardAdmin = () => app.useGuard(({ to }, next) => {
        seen.push(to.path);
        next(to.path.startsWith('/admin') ? '/login' : undefined);
    });

    const address = (mode: string) => mode === 'hash' ? window.location.hash.slice(1) : window.location.pathname + window.location.search + window.location.hash;
    const shown = () => Array.from(host.querySelectorAll<HTMLElement>('[data-page]')).map(e => e.dataset.page);

    beforeEach(() => {
        host = document.createElement('div');
        document.body.appendChild(host);
        Page.all = [];
    });

    afterEach(async () => {
        await nav.idle();
        await app.dispose();
        host.remove();
    });

    describe.each(['history', 'hash'] as const)('%s mode', mode => {
        test('a guard sees the path as the route defines it', async () => {
            prepare(mode, '/');
            guardAdmin();
            await run();
            for (const uri of ['/ADMIN', '/Admin/Users', '/aDmIn/USERS?tab=A#Top', '/ADMIN/', '/Admin/Nowhere']) {
                await app.navigate(uri);
                expect(app.router.uri).toBe('/login');
                expect(shown()).toEqual(['login']);
            }
            expect(seen).toEqual(expect.arrayContaining(['/admin', '/admin/users', '/admin/users?tab=A#Top', '/admin/', '/admin/Nowhere']));
            expect(Page.all.some(p => ['dashboard', 'users'].includes(p.name))).toBe(false);
        });

        test('opening the application at such an address does not pass the guard', async () => {
            prepare(mode, '/ADMIN/Users');
            guardAdmin();
            const entries = window.history.length;
            await run();
            expect(seen[0]).toBe('/admin/users');
            expect(shown()).toEqual(['login']);
            expect(address(mode)).toBe('/login');
            expect(window.history.length).toBe(entries);
        });

        test('the address bar takes the spelling of the route without a new entry', async () => {
            prepare(mode, '/ABOUT?q=Ab');
            const entries = window.history.length;
            await run();
            expect(address(mode)).toBe('/about?q=Ab');
            expect(app.router.uri).toBe('/about?q=Ab');
            expect(app.router.params.q).toBe('Ab');
            expect(app.router.direction).toBe('initial');
            expect(window.history.length).toBe(entries);
        });

        test('the state of the entry is kept when its address is respelled', async () => {
            prepare(mode, '/ABOUT');
            window.history.replaceState({ from: 'mail' }, '');
            await run();
            expect(address(mode)).toBe('/about');
            expect(app.router.state).toEqual({ from: 'mail' });
            expect(window.history.state.from).toBe('mail');
        });

        test('the page on screen is not built again for another spelling of its address', async () => {
            prepare(mode, '/');
            await run();
            await app.navigate('/about');
            const entries = window.history.length;
            expect(await app.navigate('/About') as any).toEqual({ ok: true, skipped: true, uri: '/about' });
            expect(address(mode)).toBe('/about');
            expect(window.history.length).toBe(entries);
            expect(Page.all.filter(p => p.name === 'about').length).toBe(1);
        });

        test('going back and forward works after a respelled address', async () => {
            prepare(mode, '/');
            await run();
            await app.navigate('/NOTES/Ab');
            await app.navigate('/ABOUT');
            await nav.traverse(() => window.history.back());
            expect(address(mode)).toBe('/notes/Ab');
            expect(app.router.direction).toBe('back');
            await nav.traverse(() => window.history.forward());
            expect(address(mode)).toBe('/about');
        });

        test('a redirect written in another case is followed and leaves no entry behind', async () => {
            prepare(mode, '/OLD');
            const entries = window.history.length;
            await run();
            expect(address(mode)).toBe('/about');
            expect(window.history.length).toBe(entries);
        });
    });

    test('hash mode: an address typed by hand is respelled in place', async () => {
        prepare('hash', '/');
        await run();
        await app.navigate('/about');
        const typed = async (hash: string) => {
            await nav.traverse(() => { window.location.hash = hash; });
            return window.location.hash;
        };
        expect(await typed('#/ABOUT')).toBe('#/about');
        const entries = window.history.length;
        expect(await typed('#/Notes/Xy')).toBe('#/notes/Xy');
        expect(window.history.length).toBe(entries + 1);
        expect(app.router.params.id).toBe('Xy');
    });

    test('parameters keep the letters they were written with', async () => {
        prepare('history', '/');
        await run();
        for (const [uri, spelled, params] of [
            ['/NOTES/AbC', '/notes/AbC', { id: 'AbC' }],
            ['/Files/V2.X/Docs/ReadMe.MD', '/files/v2.X/Docs/ReadMe.MD', { version: '2.X', path: 'Docs/ReadMe.MD' }],
            ['/FILES/v3', '/files/v3', { version: '3' }],
            ['/TAGS/%c3%a7AY/Yeşil', '/tags/%C3%A7ay/Ye%C5%9Fil', { name: 'Yeşil' }],
            ['/Tags/çay', '/tags/%C3%A7ay', {}],
            ['/ONLY/7', '/only/7', { id: '7' }],
        ] as const) {
            await app.navigate(uri);
            expect(app.router.uri).toBe(spelled);
            expect(window.location.pathname).toBe(spelled);
            expect(app.router.params).toMatchObject(params);
        }
        await app.navigate('/notes/abc');
        const result: any = await app.navigate('/notes/ABC');
        expect(result.skipped).toBeUndefined();
        expect(app.router.params.id).toBe('ABC');
    });

    test('a route defined with capital letters gives its own spelling', async () => {
        prepare('history', '/reports');
        await run();
        expect(app.router.uri).toBe('/Reports');
        expect(window.location.pathname).toBe('/Reports');
        expect(app.router.resolve('/REPORTS').result.uri).toBe('/Reports');
    });

    test('an unknown address keeps the letters it was written with', async () => {
        prepare('history', '/');
        await run();
        await app.navigate('/NoWhere/At');
        expect(app.router.ok).toBe(false);
        expect(app.router.uri).toBe('/NoWhere/At');
        expect(window.location.pathname).toBe('/NoWhere/At');
    });

    test('middlewares see an unknown address below a layout in the letters of the layout', async () => {
        prepare('history', '/');
        const middle: string[] = [];
        app.use(async (ctx: any, next: any) => { middle.push(ctx.uri); await next(); });
        await run();
        middle.length = 0;
        await app.navigate('/ADMIN/Nowhere');
        expect(middle).toEqual(['/admin/Nowhere']);
    });

    test('middleware and validate see the path as the route defines it', async () => {
        const uris: string[] = [], validated: string[] = [];
        const table: any[] = routes();
        table.find(r => r.path === '/about').validate = (e: any) => { validated.push(e.uri); return true; };
        prepare('history', '/', { routes: table });
        app.use(async (ctx, next) => {
            uris.push(ctx.uri);
            if (ctx.uri.startsWith('/admin')) ctx.rewritePath('/LOGIN');
            await next();
        });
        await run();
        await app.navigate('/About');
        await app.navigate('/ADMIN/users');
        expect(uris).toEqual(['/about', '/admin/users']);
        expect(new Set(validated)).toEqual(new Set(['/about']));
        expect(app.router.uri).toBe('/login');
    });

    test('links are active in either spelling', async () => {
        prepare('history', '/');
        const links: Record<string, any> = {};
        const bar = motifComponent('nav', (n: any) => {
            for (const to of ['/About', '/about', '/reports', '/Admin', '/ADMIN/Users', '/notes/ab', '/Notes/AB']) {
                n.controls.add(links[to] = new RouterLink({ to, activeClass: 'on', exactClass: 'here', text: to }));
            }
        });
        await run(bar);
        const marked = (cls: string) => Object.keys(links).filter(to => links[to].element.classList.contains(cls));
        await app.navigate('/About');
        expect(marked('here')).toEqual(['/About', '/about']);
        await app.navigate('/reports');
        expect(marked('here')).toEqual(['/reports']);
        await app.navigate('/admin/users');
        expect(marked('here')).toEqual(['/ADMIN/Users']);
        expect(marked('on')).toEqual(['/Admin', '/ADMIN/Users']);
        await app.navigate('/NOTES/AB');
        expect(marked('here')).toEqual(['/Notes/AB']);
    });

    describe('two routes that differ only in letter case, the first refusing the address', () => {
        const items = () => [
            { path: '/', control: page('home') },
            { path: '/Items/{number}', control: page('number'), validate: (e: any) => /^\d+$/.test(e.params.number) },
            { path: '/items/{name}', control: page('name') },
        ];

        test('guards and middlewares see the path of the route that takes it', async () => {
            prepare('history', '/', { routes: items() });
            const middle: string[] = [];
            app.use(async (ctx: any, next: any) => { middle.push(ctx.uri); await next(); });
            app.useGuard(({ to }, next) => { seen.push(to.path); next(); });
            await run();
            seen.length = middle.length = 0;
            await app.navigate('/ITEMS/abc');
            expect(shown()).toEqual(['name']);
            expect(seen).toEqual(['/items/abc']);
            await app.navigate('/ITEMS/5');
            expect(shown()).toEqual(['number']);
            expect(seen).toEqual(['/items/abc', '/Items/5']);
            expect(middle).toEqual(seen);
        });

        test('a second navigation to the same address is skipped', async () => {
            prepare('history', '/', { routes: items() });
            app.useGuard(({ to }, next) => { seen.push(to.path); next(); });
            await run();
            await app.navigate('/items/abc');
            const guarded = seen.length;
            expect(await app.navigate('/items/abc')).toEqual({ ok: true, skipped: true, uri: '/items/abc' });
            expect(seen.length).toBe(guarded);
        });

        test('an address both refuse is not found', async () => {
            const both = items();
            both[2].validate = () => false;
            prepare('history', '/', { routes: both });
            await run();
            expect((await app.navigate('/items/abc')).ok).toBe(false);
        });

        test('a layout can be the one that refuses', async () => {
            const layout = (name: string) => () => {
                const shell = new Page(name);
                shell.controls.add(new RouterView({}));
                return shell;
            };
            prepare('history', '/', { routes: [
                { path: '/', control: page('home') },
                { path: '/Items', control: layout('refused'), validate: () => false, childs: [{ path: '/{number}', control: page('number') }] },
                { path: '/items', control: layout('items'), childs: [{ path: '/{name}', control: page('name') }] },
            ] });
            const middle: string[] = [];
            app.use(async (ctx: any, next: any) => { middle.push(ctx.uri); await next(); });
            await run();
            middle.length = 0;
            await app.navigate('/ITEMS/abc');
            expect(shown()).toEqual(['items', 'name']);
            expect(middle).toEqual(['/items/abc']);
            expect(await app.navigate('/items/abc')).toEqual({ ok: true, skipped: true, uri: '/items/abc' });
        });

        test.each(['history', 'hash'] as const)('opening the application there writes the path of the route that takes it (%s mode)', async mode => {
            prepare(mode, '/ITEMS/abc?q=A', { routes: items() });
            app.useGuard(({ to }, next) => { seen.push(to.path); next(); });
            await run();
            expect(shown()).toEqual(['name']);
            expect(app.router.uri).toBe('/items/abc?q=A');
            expect(address(mode)).toBe('/items/abc?q=A');
            expect(seen[0]).toBe('/items/abc?q=A');
        });
    });
});
