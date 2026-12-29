import { Application, Component, RouterView } from '@motifx/core';

const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
const waitFor = async (cond: () => boolean, timeout = 2000) => {
    const start = Date.now();
    while (!cond()) {
        if (Date.now() - start > timeout) throw new Error('waitFor timeout');
        await new Promise(r => setTimeout(r, 5));
    }
};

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
        this.controls.add(new RouterView({}));
    }
}

const gate = () => {
    let open!: () => void;
    let fail!: (error: Error) => void;
    const passed = new Promise<void>((resolve, reject) => { open = resolve; fail = reject; });
    return { passed, open, fail };
};

const page = (name: string) => () => new Page(name);
const loaded = (name: string, wait: Promise<void>) => () => wait.then(() => ({ default: class extends Page { constructor() { super(name); } } }));
const shown = (host: HTMLElement) => Array.from(host.querySelectorAll('[data-page]')).map(e => (e as HTMLElement).dataset.page);
const alive = (name: string) => Page.all.filter(p => p.name === name && !p.isDisposed);

describe('a navigation that is still waiting when a newer one is applied', () => {
    let app: Application;
    let host: HTMLElement;
    let changes: any[];

    const start = async (at: string, routes: any[], options: any = {}, setup?: (app: Application) => void) => {
        window.history.replaceState(null, '', at);
        app = Application.CreateBuilder().build();
        app.useRouter({ routes, mode: 'history', ...options });
        changes = [];
        app.onRouterChanged((e: any) => { changes.push([e.uri, e.initial]); });
        setup?.(app);
        app.run(host);
        await tick(20);
    };

    const expectShown = (name: string) => {
        expect(shown(host)).toEqual([name]);
        expect(app.router.uri).toBe('/' + name);
        expect(window.location.pathname).toBe('/' + name);
        expect(app.router.ok).toBe(true);
    };

    beforeEach(() => {
        Page.all = [];
        host = document.createElement('div');
        document.body.appendChild(host);
    });

    afterEach(async () => {
        try { await app?.dispose(); } catch { }
        host.remove();
    });

    test('a page that finishes loading late does not remove the page on screen', async () => {
        const load = gate();
        await start('/a', [{ path: '/a', control: page('a') }, { path: '/slow', control: loaded('slow', load.passed) }, { path: '/b', control: page('b') }]);
        const slow = app.navigate('/slow');
        await tick();
        expect((await app.navigate('/b')).ok).toBe(true);
        load.open();
        expect(await slow).toEqual({ ok: false, uri: '/slow', cancelled: true, reason: 'superseded' });
        await tick(20);
        expectShown('b');
        await waitFor(() => alive('slow').length === 0);
        expect(alive('b').length).toBe(1);
        expect(changes).toEqual([['/a', true], ['/b', false]]);
        await app.navigate('/slow');
        expectShown('slow');
    });

    test('the same holds for a page inside a layout, and the layout stays', async () => {
        const load = gate();
        const shell = new Shell();
        await start('/a', [{ path: '/', control: () => shell, childs: [{ path: '/a', control: page('a') }, { path: '/slow', control: loaded('slow', load.passed) }, { path: '/b', control: page('b') }] }]);
        expect(shown(host)).toEqual(['a']);
        const slow = app.navigate('/slow');
        await tick();
        await app.navigate('/b');
        load.open();
        await slow;
        await tick(20);
        expectShown('b');
        expect(shell.isDisposed).toBe(false);
        expect(host.querySelectorAll('main').length).toBe(1);
    });

    test('of two loading pages the one asked for last stays, whichever loads first', async () => {
        const first = gate(), second = gate();
        await start('/a', [{ path: '/a', control: page('a') }, { path: '/one', control: loaded('one', first.passed) }, { path: '/two', control: loaded('two', second.passed) }]);
        const one = app.navigate('/one');
        await tick();
        const two = app.navigate('/two');
        await tick();
        first.open();
        await one;
        await tick(20);
        expect(shown(host)).toEqual(['a']);
        second.open();
        await two;
        expectShown('two');
    });

    test('a page that fails to load late does not put the error page over the page on screen', async () => {
        const load = gate();
        const log = jest.spyOn(console, 'error').mockImplementation(() => { });
        try {
            await start('/a', [{ path: '/a', control: page('a') }, { path: '/slow', control: loaded('slow', load.passed) }, { path: '/b', control: page('b') }]);
            const slow = app.navigate('/slow');
            await tick();
            await app.navigate('/b');
            load.fail(new Error('network'));
            expect((await slow).reason).toBe('superseded');
            await tick(20);
            expectShown('b');
            expect(log.mock.calls.some(call => String(call[0]).includes('MJX304'))).toBe(true);
        } finally {
            log.mockRestore();
        }
    });

    test.each(['guard', 'middleware', 'onLeave'])('a navigation held by a slow %s does not take the user back', async (kind) => {
        const hold = gate();
        let left = 0;
        await start('/a',
            [{ path: '/a', control: page('a'), onLeave: () => kind === 'onLeave' && ++left === 1 ? hold.passed : undefined }, { path: '/slow', control: page('slow') }, { path: '/b', control: page('b') }],
            {},
            app => {
                if (kind === 'guard') app.useGuard(async (ctx, next) => { if (ctx.to.path === '/slow') await hold.passed; next(); });
                if (kind === 'middleware') app.use(async (ctx: any, next: any) => { if (ctx.uri === '/slow') await hold.passed; await next(); });
            });
        const slow = app.navigate('/slow');
        await tick();
        await app.navigate('/b');
        const entries = window.history.length;
        hold.open();
        expect(await slow).toEqual({ ok: false, uri: '/slow', cancelled: true, reason: 'superseded' });
        await tick(20);
        expectShown('b');
        expect(window.history.length).toBe(entries);
        expect(Page.all.some(p => p.name === 'slow')).toBe(false);
    });

    test('a late redirect of a guard does not take the user away', async () => {
        const hold = gate();
        await start('/a', [{ path: '/a', control: page('a') }, { path: '/slow', control: page('slow') }, { path: '/login', control: page('login') }, { path: '/b', control: page('b') }], {},
            app => app.useGuard(async (ctx, next) => { if (ctx.to.path !== '/slow') return next(); await hold.passed; next('/login'); }));
        const slow = app.navigate('/slow');
        await tick();
        await app.navigate('/b');
        hold.open();
        expect((await slow).reason).toBe('superseded');
        await tick(20);
        expectShown('b');
    });

    test('a redirect keeps the place of the navigation it came from', async () => {
        const first = gate(), second = gate(), login = gate();
        await start('/a', [{ path: '/a', control: page('a') }, { path: '/slow', control: page('slow') }, { path: '/login', control: page('login') }, { path: '/b', control: page('b') }], {},
            app => app.useGuard(async (ctx, next) => {
                if (ctx.to.path === '/slow') { await first.passed; return next('/login'); }
                if (ctx.to.path === '/login') await login.passed;
                if (ctx.to.path === '/b') await second.passed;
                next();
            }));
        const slow = app.navigate('/slow');
        await tick();
        const b = app.navigate('/b');
        await tick();
        first.open();
        await tick();
        second.open();
        await b;
        login.open();
        expect((await slow).reason).toBe('superseded');
        await tick(20);
        expectShown('b');
    });

    test('a newer navigation that is cancelled does not stop the waiting one', async () => {
        const hold = gate();
        await start('/a', [{ path: '/a', control: page('a') }, { path: '/slow', control: page('slow') }, { path: '/no', control: page('no') }], {},
            app => app.useGuard(async (ctx, next) => { if (ctx.to.path === '/slow') await hold.passed; next(ctx.to.path === '/no' ? false : undefined); }));
        const slow = app.navigate('/slow');
        await tick();
        expect((await app.navigate('/no')).reason).toBe('guard');
        hold.open();
        expect((await slow).ok).toBe(true);
        expectShown('slow');
    });

    test('an overtaken opening navigation is not announced', async () => {
        const load = gate();
        await start('/slow', [{ path: '/slow', control: loaded('slow', load.passed) }, { path: '/b', control: page('b') }]);
        await app.navigate('/b');
        load.open();
        await tick(20);
        expectShown('b');
        expect(changes).toEqual([['/b', false]]);
    });

    test('the opening navigation is still announced, before the newer one, when nothing newer has finished', async () => {
        await start('/a', [{ path: '/a', control: page('a') }, { path: '/b', control: page('b') }], {}, app => { void Promise.resolve().then(() => app.navigate('/b')); });
        await tick(20);
        expectShown('b');
        expect(changes).toEqual([['/a', true], ['/b', false]]);
    });

    test('a restart overtaken by a navigation keeps the old page until the new one is ready', async () => {
        const first = gate(), second = gate();
        await start('/a', [{ path: '/', control: loaded('root', first.passed) }, { path: '/a', control: page('a') }, { path: '/b', control: loaded('b', second.passed) }]);
        const restart = app.restartRouter();
        await tick();
        const b = app.navigate('/b');
        await tick();
        first.open();
        await restart;
        await tick(20);
        expect(shown(host)).toEqual(['a']);
        second.open();
        await b;
        await tick(20);
        expectShown('b');
        await waitFor(() => alive('a').length === 0 && alive('root').length === 0);
    });

    test('a held back navigation that is overtaken leaves the address of the newer one', async () => {
        const hold = gate();
        await start('/a', [{ path: '/a', control: page('a') }, { path: '/b', control: page('b') }, { path: '/c', control: page('c') }, { path: '/d', control: page('d') }], {},
            app => app.useGuard(async (ctx, next) => { if (ctx.to.direction === 'back') await hold.passed; next(); }));
        await app.navigate('/b');
        await app.navigate('/c');
        window.history.go(-2);
        await waitFor(() => window.location.pathname === '/a');
        await tick(20);
        await app.navigate('/d', { replace: true });
        hold.open();
        await tick(60);
        expectShown('d');
    });

    describe('with the navigation stack', () => {
        test('the page left before the overtaken navigation is the one kept, and going back shows it again', async () => {
            const load = gate();
            await start('/a', [{ path: '/a', control: page('a') }, { path: '/slow', control: loaded('slow', load.passed) }, { path: '/b', control: page('b') }], { stack: true });
            const a = Page.all.find(p => p.name === 'a')!;
            const slow = app.navigate('/slow');
            await tick();
            await app.navigate('/b');
            load.open();
            await slow;
            await tick(40);
            expectShown('b');
            expect(a.isDisposed).toBe(false);
            expect(app.router.stack!.map((e: any) => [e.uri, e.current, e.retained])).toEqual([['/a', false, true], ['/slow', false, false], ['/b', true, false]]);
            window.history.go(-2);
            await waitFor(() => shown(host)[0] === 'a');
            await tick(20);
            expectShown('a');
            expect(alive('a')).toEqual([a]);
        });

        test('a kept page taken by an overtaken back navigation stays in the stack', async () => {
            const hold = gate();
            let entering = 0;
            await start('/a', [{ path: '/a', control: page('a'), onEntering: () => ++entering === 2 ? hold.passed : undefined }, { path: '/b', control: page('b') }, { path: '/c', control: page('c') }], { stack: true });
            const a = Page.all.find(p => p.name === 'a')!;
            await app.navigate('/b');
            window.history.back();
            await waitFor(() => entering === 2);
            await app.navigate('/c');
            hold.open();
            await tick(40);
            expectShown('c');
            expect(a.isDisposed).toBe(false);
            await waitFor(() => alive('b').length === 0);
            window.history.back();
            await waitFor(() => shown(host)[0] === 'a');
            await tick(20);
            expectShown('a');
            expect(alive('a')).toEqual([a]);
        });
    });
});
