import { Application, Component, RouterView } from '@motifx/core';
import { trackRouter } from '../helpers/router-traversal';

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

const page = (name: string) => () => new Page(name);
const alive = (name: string) => Page.all.filter(p => p.name === name && !p.isDisposed);

describe('a back or forward move that is redirected to the page on screen', () => {
    let app: Application;
    let host: HTMLElement;
    let nav: ReturnType<typeof trackRouter>;
    let signedIn: boolean;

    const start = async (mode: 'history' | 'hash', options: any = {}) => {
        window.history.replaceState(null, '', mode === 'hash' ? '/#/' : '/');
        app = Application.CreateBuilder().build();
        app.useRouter({
            mode,
            routes: [
                { path: '/', control: page('home') },
                { path: '/a', control: page('a') },
                { path: '/b', control: page('b') },
                { path: '/login', control: page('login') },
                { path: '/old', redirect: '/login' },
                { path: '/older', redirect: '/old' },
            ],
            ...options,
        });
        app.useGuard(({ to }, next) => next(!signedIn && ['/a', '/b'].includes(to.path) ? '/login' : undefined));
        nav = trackRouter(app);
        app.run(host);
        await nav.idle();
    };

    const address = () => {
        const hash = window.location.hash;
        return hash ? hash.slice(1) : window.location.pathname + window.location.search;
    };
    const shown = () => Array.from(host.querySelectorAll<HTMLElement>('[data-page]')).filter(e => e.style.display !== 'none').map(e => e.dataset.page);
    const back = () => nav.traverse(() => window.history.back());
    const forward = () => nav.traverse(() => window.history.forward());

    const step = async (delta: number, mode: 'history' | 'hash' = 'hash') => {
        if (mode === 'history') return nav.traverse(() => window.history.go(delta));
        const moved = new Promise<void>(resolve => window.addEventListener('popstate', () => resolve(), { once: true }));
        window.history.go(delta);
        await moved;
        await new Promise(r => setTimeout(r, 0));
        await nav.idle();
    };

    const expectLogin = () => {
        expect(address()).toBe('/login');
        expect(app.router.uri).toBe('/login');
        expect(shown()).toEqual(['login']);
    };

    beforeEach(() => {
        host = document.createElement('div');
        document.body.appendChild(host);
        signedIn = true;
        Page.all = [];
    });

    afterEach(async () => {
        await app.dispose();
        host.remove();
    });

    describe.each(['history', 'hash'] as const)('%s mode', mode => {
        test('back to a guarded address keeps the login page and shows its address', async () => {
            await start(mode);
            await app.navigate('/a');
            signedIn = false;
            await app.navigate('/login');
            const entries = window.history.length;
            const login = alive('login')[0];
            await back();
            expectLogin();
            expect(window.history.length).toBe(entries);
            expect(alive('login')).toEqual([login]);
            await back();
            expect(address()).toBe('/');
            expect(shown()).toEqual(['home']);
        });

        test('back over several guarded addresses shows the login address each time', async () => {
            await start(mode);
            await app.navigate('/a');
            await app.navigate('/b');
            signedIn = false;
            await app.navigate('/login');
            await back();
            expectLogin();
            await back();
            expectLogin();
            await back();
            expect(shown()).toEqual(['home']);
            await forward();
            expectLogin();
            await step(1, mode);
            expectLogin();
            await app.navigate('/');
            await back();
            expectLogin();
            expect(window.history.state.__motifHistory.index).toBe(2);
        });

        test('a cancelled back from after two equal entries returns to the page on screen', async () => {
            await start(mode);
            await app.navigate('/login');
            await app.navigate('/a');
            await back();
            signedIn = false;
            await forward();
            await step(-1, mode);
            await step(1, mode);
            await app.navigate('/');
            let block = true;
            app.useGuard((_ctx, next) => next(block ? false : undefined));
            await back();
            expect(address()).toBe('/');
            expect(shown()).toEqual(['home']);
            block = false;
            await back();
            expectLogin();
        });

        test('forward to a guarded address keeps the login page and shows its address', async () => {
            await start(mode);
            await app.navigate('/login');
            await app.navigate('/a');
            await back();
            signedIn = false;
            await forward();
            expectLogin();
            await app.navigate('/');
            await back();
            expectLogin();
        });

        test('the redirected entry carries no state of the blocked page', async () => {
            await start(mode);
            await app.navigate('/a', { state: { secret: 1 } });
            signedIn = false;
            await app.navigate('/login');
            await back();
            expectLogin();
            expect(window.history.state.secret).toBeUndefined();
        });

        test('a redirect that ends at the page on screen through several steps shows its address', async () => {
            await start(mode);
            await app.navigate('/a');
            await app.navigate('/login');
            app.useGuard(({ to }, next) => next(to.path === '/a' ? '/older' : undefined));
            await back();
            expectLogin();
        });
    });

    test('hash mode: an address typed by hand that redirects to the page on screen is corrected', async () => {
        await start('hash');
        await app.navigate('/login');
        await nav.traverse(() => { window.location.hash = '#/old'; });
        expectLogin();
        await nav.traverse(() => { window.location.hash = '#/older'; });
        expectLogin();
        signedIn = false;
        await nav.traverse(() => { window.location.hash = '#/a'; });
        expectLogin();
    });

    test('a link to a redirect of the page on screen changes neither the address nor the history', async () => {
        await start('history');
        await app.navigate('/login');
        const entries = window.history.length;
        const state = window.history.state;
        signedIn = false;
        for (const uri of ['/a', '/old', '/older']) {
            expect((await app.navigate(uri) as any)).toMatchObject({ ok: true, skipped: true, uri: '/login' });
            expectLogin();
        }
        expect(window.history.length).toBe(entries);
        expect(window.history.state).toEqual(state);
    });

    describe('with the navigation stack', () => {
        const stack = () => app.router.stack!.map((e: any) => `${e.index}:${e.uri}${e.current ? '*' : ''}${e.retained ? '+' : ''}`);

        test('the blocked page is released and the stack follows the history', async () => {
            await start('history', { stack: true });
            await app.navigate('/a');
            signedIn = false;
            await app.navigate('/login');
            expect(stack()).toEqual(['0:/+', '1:/a+', '2:/login*']);
            await back();
            expectLogin();
            expect(stack()).toEqual(['0:/+', '1:/login*', '2:/login']);
            await waitFor(() => alive('a').length === 0);
            await back();
            expect(shown()).toEqual(['home']);
            expect(stack()).toEqual(['0:/*', '1:/login', '2:/login']);
        });

        test('moving between two entries of the page on screen is followed', async () => {
            await start('history', { stack: true });
            await app.navigate('/a');
            signedIn = false;
            await app.navigate('/login');
            await back();
            await forward();
            expectLogin();
            expect(stack()).toEqual(['0:/+', '1:/login', '2:/login*']);
        });

        test('hash mode: moving between two entries of the page on screen is followed', async () => {
            await start('hash', { stack: true });
            await app.navigate('/a');
            signedIn = false;
            await app.navigate('/login');
            await back();
            await step(1);
            expectLogin();
            expect(stack()).toEqual(['0:/+', '1:/login', '2:/login*']);
        });

        test('an address typed by hand drops the entries after it', async () => {
            await start('hash', { stack: true });
            await app.navigate('/login');
            await app.navigate('/a');
            await back();
            await nav.traverse(() => { window.location.hash = '#/old'; });
            expectLogin();
            expect(stack()).toEqual(['0:/+', '1:/login', '2:/login*']);
        });

        const swipe = () => {
            const login = alive('login')[0].element as unknown as HTMLElement;
            const touch = (type: string, x: number) => {
                const ev: any = new Event(type, { bubbles: true, cancelable: true });
                Object.defineProperty(ev, 'touches', { value: type === 'touchend' ? [] : [{ clientX: x, clientY: 100 }] });
                login.dispatchEvent(ev);
            };
            touch('touchstart', 5);
            touch('touchmove', 15);
            touch('touchmove', 900);
            touch('touchend', 900);
            return login;
        };

        test.each(['history', 'hash'] as const)('%s mode: a swipe back that stays on the page on screen puts the page back', async mode => {
            await start(mode, { stack: { retain: true, swipeBack: true, duration: 0 } });
            await app.navigate('/a');
            signedIn = false;
            await app.navigate('/login');
            let login!: HTMLElement;
            await nav.traverse(() => { login = swipe(); });
            await waitFor(() => !login.style.transform);
            expectLogin();
            await waitFor(() => alive('a').length === 0);
            expect(shown()).toEqual(['login']);

            await step(1, mode);
            expect(stack()).toEqual(['0:/+', '1:/login', '2:/login*']);
            swipe();
            expect(login.style.transform).not.toBe('');
            await waitFor(() => !login.style.transform);
            expectLogin();
            expect(stack()).toEqual(['0:/+', '1:/login*', '2:/login']);
        });
    });
});
