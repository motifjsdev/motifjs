import { Application, Component, RouterView } from '@motifx/core';
import { trackRouter } from '../helpers/router-traversal';

const make = (name: string, shell = false) => () => {
    const c = new Component(shell ? 'main' : 'section');
    (c.element as HTMLElement).dataset.page = name;
    if (shell) c.controls.add(new RouterView({}));
    return c;
};
const home = { path: '/', control: make('home') };

describe('an unknown address next to a root parameter route', () => {
    let app: Application;
    let host: HTMLElement;
    let nav: ReturnType<typeof trackRouter>;

    const start = async (routes: any[], at = '/', mode: 'history' | 'hash' = 'history') => {
        window.history.replaceState(null, '', mode === 'hash' ? '/#' + at : at);
        host = document.body.appendChild(document.createElement('div'));
        app = Application.CreateBuilder().build();
        app.useRouter({ routes, mode, fallbacks: { notFound: make('missing') } });
        nav = trackRouter(app);
        app.run(host);
        await nav.idle();
    };
    const shown = () => Array.from(host.querySelectorAll<HTMLElement>('[data-page]')).map(e => e.dataset.page);

    afterEach(async () => {
        await nav.idle();
        await app.dispose();
        host.remove();
        window.history.replaceState(null, '', '/');
    });

    test.each(['/{slug}', '/{slug?}', '/{slug:x}'])('%s takes one segment only', async path => {
        await start([home, { path, control: make('entry') }]);
        await app.navigate('/a');
        expect(shown()).toEqual(['entry']);
        expect(app.router.params.slug).toBe('a');
        await app.navigate('/a/b');
        expect(shown()).toEqual(['missing']);
        expect(app.router.ok).toBe(false);
        expect(app.router.params.path).toBe('/a/b');
    });

    test.each(['history', 'hash'] as const)('the not-found page is shown when the application opens there (%s)', async mode => {
        await start([home, { path: '/{slug}', control: make('entry') }], '/a/b', mode);
        expect(shown()).toEqual(['missing']);
    });

    test('an address its validate refuses is not found', async () => {
        await start([home, { path: '/{slug}', control: make('entry'), validate: (e: any) => e.params.slug === 'good' }]);
        await app.navigate('/good');
        expect(shown()).toEqual(['entry']);
        await app.navigate('/bad');
        expect(shown()).toEqual(['missing']);
    });

    test('an unknown address under another layout stays in that layout', async () => {
        await start([home, { path: '/{slug}', control: make('entry') }, { path: '/docs', control: make('docs', true), childs: [{ path: '/', control: make('index') }] }]);
        await app.navigate('/docs/nope');
        expect(shown()).toEqual(['docs', 'missing']);
    });

    test.each(['/*', '*'])('a route written as %s still answers every unknown address', async path => {
        await start([home, { path: '/{slug}', control: make('entry') }, { path, control: make('any') }]);
        await app.navigate('/a/b?x=1');
        expect(shown()).toEqual(['any']);
        expect(app.router.ok).toBe(true);
        await app.navigate('/a');
        expect(shown()).toEqual(['entry']);
    });

    test('a /* route inside the root layout keeps the layout', async () => {
        await start([{ path: '/', control: make('shell', true), childs: [{ path: '/', control: make('home') }, { path: '/*', control: make('any') }] }]);
        await app.navigate('/a/b');
        expect(shown()).toEqual(['shell', 'any']);
    });

    test('the validate of a /* route is asked', async () => {
        const asked: string[] = [];
        await start([home, { path: '/*', control: make('any'), validate: (e: any) => { asked.push(e.uri); return e.uri !== '/no/way'; } }]);
        await app.navigate('/a/b');
        expect(shown()).toEqual(['any']);
        await app.navigate('/no/way');
        expect(shown()).toEqual(['missing']);
        expect(asked).toEqual(['/a/b', '/no/way']);
    });

    test('a rest parameter route answers every address as before', async () => {
        await start([home, { path: '/{path+}', control: make('rest') }]);
        await app.navigate('/a/b/c');
        expect(shown()).toEqual(['rest']);
        expect(app.router.params.path).toBe('a/b/c');
    });
});
