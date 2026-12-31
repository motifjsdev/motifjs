/**
 * @jest-environment jsdom
 */
import { Application, Component, ServiceCollection, ServiceProvider, errorHandler, reactive } from '@motifx/core';

class Session { constructor(readonly no: number) { } }
class Cart { lines = reactive([{ id: 1 }]); }

let started: Application[] = [];
const start = (name: string, no: number) => {
    const builder = Application.CreateBuilder();
    builder.services.addSingleton(Session, { useFactory: () => new Session(no) });
    builder.services.addScoped(Cart, { useFactory: () => new Cart() });
    const app = builder.build();
    (app as any).label = name;
    started.push(app);
    return { app, builder };
};
const host = () => document.body.appendChild(document.createElement('div'));

const own = (name: string, descriptor: PropertyDescriptor) => (page: Component) => { Object.defineProperty(page, name, { configurable: true, enumerable: true, ...descriptor }); };
const fails = () => { throw new Error('not loaded'); };
const members: [string, (page: Component) => void][] = [
    ['an application field', own('application', { value: { name: 'loan' }, writable: true })],
    ['an application field with a state of its own', own('application', { value: { state: 'disposing' }, writable: true })],
    ['an application method', own('application', { value: () => 'x', writable: true })],
    ['an application getter', own('application', { get: () => ({ no: 7 }) })],
    ['an application getter that throws', own('application', { get: fails })],
    ['a provider field', own('provider', { value: { name: 'google' }, writable: true })],
    ['a provider method', own('provider', { value: () => 'x', writable: true })],
    ['a provider getter that throws', own('provider', { get: fails })],
];

describe('a component with a member of its own called application or provider', () => {
    let reported: any[];
    let off: () => void;
    let spy: jest.SpyInstance;

    beforeEach(() => {
        reported = [];
        off = errorHandler.addListener((e: any) => { reported.push(e); });
        spy = jest.spyOn(console, 'error').mockImplementation(() => { });
    });
    afterEach(async () => {
        for (const app of started) await app.dispose();
        started = [];
        off();
        spy.mockRestore();
        document.body.innerHTML = '';
    });

    const seen: string[] = [];
    const page = (add: (page: Component) => void) => {
        seen.length = 0;
        const note = (when: string) => (c: Component) => { seen.push(`${when} ${c.getService(Session)?.no} ${(c.context as any)?.label}`); };
        const child = new Component('span', { onBuilt: note('built'), onDisposing: note('disposing'), onDisposed: note('disposed') } as any);
        const root = new Component('section');
        root.controls.add(child);
        add(root);
        return { root, child };
    };

    test.each(members)('%s: the children keep their application and services until they are disposed', async (_name, add) => {
        const { app } = start('first', 1);
        const { root, child } = page(add);
        app.run(host(), root);
        await app.dispose();
        expect(seen).toEqual(['built 1 first', 'disposing 1 first', 'disposed 1 first']);
        expect([root.isDisposed, child.isDisposed]).toEqual([true, true]);
        expect(reported).toEqual([]);
    });

    test.each(members)('%s: also when the next application starts while the first one is disposed', async (_name, add) => {
        const { app } = start('first', 1);
        const { root, child } = page(add);
        app.run(host(), root);
        const disposing = app.dispose();
        const next = start('next', 2).app;
        next.run(host(), new Component('p'));
        await disposing;
        expect(seen).toEqual(['built 1 first', 'disposing 1 first', 'disposed 1 first']);
        expect([root.isDisposed, child.isDisposed]).toEqual([true, true]);
        expect(reported).toEqual([]);
    });

    test.each(members)('%s, in the page layer', async (_name, add) => {
        const { app } = start('first', 1);
        app.run(host(), new Component('p'));
        const { root } = page(add);
        app.layer.controls.add(root);
        const disposing = app.dispose();
        const next = start('next', 2).app;
        next.run(host(), new Component('p'));
        await disposing;
        expect(seen).toEqual(['built 1 first', 'disposing 1 first', 'disposed 1 first']);
        expect(root.isDisposed).toBe(true);
        expect(reported).toEqual([]);
    });

    test.each(members)('%s: services come from the new provider after rebuild()', (_name, add) => {
        const { app, builder } = start('first', 1);
        const { root, child } = page(add);
        app.run(host(), root);
        const before = child.getService(Session);
        builder.rebuild();
        expect(child.serviceProvider).toBe(app.provider);
        expect(child.getService(Session)).toBe(app.provider.get(Session));
        expect(child.getService(Session)).not.toBe(before);
    });

    test('a ServiceProvider the application puts on a component still serves its children', () => {
        const { app } = start('first', 1);
        const services = new ServiceCollection();
        services.addSingleton(Session, { useFactory: () => new Session(9) });
        const provider = services.buildServiceProvider();
        const { root, child } = page(own('provider', { value: provider, writable: true }));
        app.run(host(), root);
        expect(child.serviceProvider).toBe(provider);
        expect(child.serviceProvider).toBeInstanceOf(ServiceProvider);
        expect(child.getService(Session)!.no).toBe(9);
    });

    test.each(members)('%s: devtools show the component and its services', (_name, add) => {
        const { app } = start('first', 1);
        app.useDevelopment(true);
        try {
            const { root, child } = page(add);
            app.run(host(), root);
            const hook = (globalThis as any).__MOTIF_DEVTOOLS__;
            const path = hook.pathOfElement(child.element);
            expect(hook.inspect(path).services.scope).toEqual(expect.objectContaining({ kind: 'root' }));
            expect(Array.isArray(hook.getStores())).toBe(true);
        } finally {
            app.useDevelopment(false);
            delete (globalThis as any).__MOTIF_DEV__;
        }
    });

    const marks: [string, (c: Component, app: Application) => void][] = [
        ['the application', (c, app) => own('application', { value: app, writable: true })(c)],
        ['a stored context', (c) => own('application', { value: c.context, writable: true })(c)],
        ['a getter that gives the application', (c, app) => own('application', { get: () => app })(c)],
    ];
    const places: [string, (mark: (c: Component) => void, child: Component) => Component][] = [
        ['on a root of its own', (mark, child) => {
            const root = new Component(host());
            mark(root);
            root.build();
            root.controls.add(child);
            return root;
        }],
        ['on a component in between', (mark, child) => {
            const root = new Component(host());
            const middle = new Component('section');
            mark(middle);
            root.build();
            middle.controls.add(child);
            root.controls.add(middle);
            return root;
        }],
    ];

    test.each(places.flatMap(([where, place]) => marks.flatMap(([what, mark]) => [false, true].map(restart => [what, where, restart ? 'the next application starts meanwhile' : 'nothing else starts', place, mark, restart] as const))))(
        '%s put %s names the application its children are disposed with: %s', async (_what, _where, _when, place, mark, restart) => {
            const { app } = start('first', 1);
            app.run(host(), new Component('p'));
            const { child } = page(() => { });
            const root = place(c => mark(c, app), child);
            const disposing = app.dispose();
            if (restart) start('next', 2).app.run(host(), new Component('p'));
            await root.dispose();
            await disposing;
            expect(seen).toEqual(['built 1 first', 'disposing 1 first', 'disposed 1 first']);
            expect(reported).toEqual([]);
        });

    test.each([
        ['the page', (app: Application, root: Component) => { app.run(host(), root); }],
        ['the page layer', (app: Application, root: Component) => { app.run(host(), new Component('p')); app.layer.controls.add(root); }],
    ])('an application getter that gives the context of its component does not change the services its children are disposed with: %s', async (_where, put) => {
        const { app } = start('first', 1);
        const { root, child } = page(c => own('application', { get: () => c.context })(c));
        put(app, root);
        expect((root as any).application.label).toBe('first');
        const disposing = app.dispose();
        start('next', 2).app.run(host(), new Component('p'));
        await child.dispose();
        await disposing;
        expect(seen.map(entry => entry.split(' ').slice(0, 2).join(' '))).toEqual(['built 1', 'disposing 1', 'disposed 1']);
        expect(root.isDisposed).toBe(true);
        expect(reported).toEqual([]);
    });

    const others: [string, (gone: { app: Application, context: any }) => (c: Component) => void][] = [
        ['a getter that gives Application.main', () => own('application', { get: () => Application.main })],
        ['an application disposed earlier', gone => own('application', { value: gone.app, writable: true })],
        ['a stored context of an application disposed earlier', gone => own('application', { value: gone.context, writable: true })],
    ];
    const gone = async () => {
        const { app } = start('gone', 0);
        const root = new Component('p');
        app.run(host(), root);
        const context = root.context;
        await app.dispose();
        return { app, context };
    };

    test.each(others.flatMap(([what, mark]) => [
        [what, 'the page', mark, (app: Application, root: Component) => { app.run(host(), root); }] as const,
        [what, 'the page layer', mark, (app: Application, root: Component) => { app.run(host(), new Component('p')); app.layer.controls.add(root); }] as const,
    ]))('%s on a component in %s: the children keep their application when the next one starts', async (_what, _where, mark, put) => {
        const add = mark(await gone());
        const { app } = start('first', 1);
        const { root } = page(add);
        put(app, root);
        const disposing = app.dispose();
        start('next', 2).app.run(host(), new Component('p'));
        await disposing;
        expect(seen).toEqual(['built 1 first', 'disposing 1 first', 'disposed 1 first']);
        expect(reported).toEqual([]);
    });

    test.each([['nothing else starts', false, 'first', 1], ['the next application starts meanwhile', true, 'next', 2]] as const)(
        'a root of its own that holds an application disposed earlier uses the current application: %s', async (_when, restart, name, no) => {
            const before = await gone();
            const { app } = start('first', 1);
            app.run(host(), new Component('p'));
            const { child } = page(() => { });
            const root = new Component(host());
            own('application', { value: before.app, writable: true })(root);
            root.build();
            root.controls.add(child);
            const disposing = app.dispose();
            if (restart) start('next', 2).app.run(host(), new Component('p'));
            await root.dispose();
            await disposing;
            expect(seen).toEqual(['built 1 first', `disposing ${no} ${name}`, `disposed ${no} ${name}`]);
            expect(reported).toEqual([]);
        });

    test('a root of its own that holds an application disposed earlier is not tied to the one being disposed: it uses the next one', async () => {
        const before = await gone();
        const slow = () => {
            let open = () => { };
            const held = new Promise<void>(r => { open = r; });
            return { open: () => { open(); }, part: Object.assign(new Component('i'), { disposeAsync: () => held }) as any };
        };
        const { app } = start('first', 1);
        const shell = new Component('p');
        const slowShell = slow();
        shell.controls.add(slowShell.part);
        app.run(host(), shell);
        seen.length = 0;
        const root = new Component(host());
        own('application', { value: before.app, writable: true })(root);
        const slowRoot = slow();
        root.controls.add(slowRoot.part);
        root.build();
        root.onDisposing = () => { seen.push(`disposing ${root.getService(Session)?.no}`); };
        root.onDisposed = () => { seen.push(`disposed ${root.getService(Session)?.no}`); };
        const disposing = app.dispose();
        const left = root.disposeAsync();
        expect(seen).toEqual(['disposing 1']);
        start('next', 2).app.run(host(), new Component('p'));
        slowRoot.open();
        await left;
        slowShell.open();
        await disposing;
        expect(seen).toEqual(['disposing 1', 'disposed 2']);
    });

    test('a component without a parent that is disposed with the application keeps its services when the next one starts', async () => {
        const { app } = start('first', 1);
        const { child: loose } = page(() => { });
        loose.parent!.controls.silentDetach(loose);
        loose.build();
        let leave = () => { };
        const held = new Promise<void>(r => { leave = r; });
        loose.controls.add(Object.assign(new Component('p'), { disposeAsync: () => held }) as any);
        const root = new Component('section');
        root.controls.add(Object.assign(new Component('p'), { disposeAsync: () => loose.disposeAsync() }) as any);
        app.run(host(), root);
        const disposing = app.dispose();
        while (seen.length < 2) await Promise.resolve();
        expect(seen).toEqual(['built 1 first', 'disposing 1 first']);
        start('next', 2).app.run(host(), new Component('p'));
        leave();
        await disposing;
        expect(seen).toEqual(['built 1 first', 'disposing 1 first', 'disposed 1 first']);
    });

    test.each([
        ['no provider member', () => { }],
        ['a provider getter that throws', own('provider', { get: fails })],
    ])('devtools name the scoped service that holds a store: a page with %s', (_name, add) => {
        const { app } = start('first', 1);
        app.useDevelopment(true);
        try {
            const root = new Component('section');
            add(root);
            const part = Object.assign(new Component('aside'), { provider: app.provider.createScope() });
            root.controls.add(part);
            app.run(host(), root);
            expect(part.getService(Cart)).toBeInstanceOf(Cart);
            const holders = (globalThis as any).__MOTIF_DEVTOOLS__.getStores().flatMap((s: any) => s.holders);
            expect(holders).toContainEqual(expect.objectContaining({ kind: 'service', token: 'Cart', lifetime: 'scoped', field: 'lines' }));
        } finally {
            app.useDevelopment(false);
            delete (globalThis as any).__MOTIF_DEV__;
        }
    });
});
