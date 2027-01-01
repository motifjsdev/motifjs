/**
 * @jest-environment jsdom
 */
import { Application, Component, Transport, TransportTo, errorHandler, motifFragment, reactive } from '@motifx/core';

const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
const until = async (done: () => boolean) => { for (let i = 0; i < 400 && !done(); i++) await tick(5); };

describe('a child of TransportTo that throws while it is sent to the slot', () => {
    let app: Application;
    let page: Component;
    let reported: any[];
    let off: () => void;
    let spy: jest.SpyInstance;
    let live: Set<string>;

    beforeEach(() => {
        reported = [];
        live = new Set();
        off = errorHandler.addListener((e: any) => { reported.push(e); });
        spy = jest.spyOn(console, 'error').mockImplementation(() => { });
        app = Application.CreateBuilder().build();
        page = new Component('main');
        app.run(document.body.appendChild(document.createElement('div')), page);
    });
    afterEach(async () => {
        await app.dispose();
        off();
        spy.mockRestore();
        document.body.innerHTML = '';
    });

    const command = (name: string, broken = false, build: () => void = () => { }) => {
        const button = new Component('button');
        live.add(name);
        button.motif.setDisposable(() => { live.delete(name); });
        button.view = () => {
            if (broken) throw new Error(name);
            build();
            button.element!.textContent = name;
            return null as any;
        };
        return button;
    };
    const slot = (mode: 'merge' | 'replace') => {
        const header = new Component('header');
        header.controls.add(new Transport({ name: 'commands', mode }));
        page.controls.add(header);
        return header;
    };
    const sender = (...children: Component[]) => {
        const to = new TransportTo({ name: 'commands' });
        to.controls.add(...children);
        return to;
    };
    const texts = (c: Component) => Array.from((c.element as HTMLElement).querySelectorAll('button')).map(b => b.textContent).filter(Boolean);
    const buttons = (c: Component) => (c.element as HTMLElement).querySelectorAll('button').length;
    const errors = () => reported.map(e => [e.code, e.cause?.message]);

    const names = ['Save', 'Print', 'Close'];
    const modes = ['merge', 'replace'] as const;
    const cases = modes.flatMap(mode => names.map(name => [name, mode] as const));

    test.each(cases)('%s throws, %s slot: the others are in the slot and all of them go with the sender', async (failing, mode) => {
        const header = slot(mode);
        const to = sender(...names.map(name => command(name, name === failing)));
        page.controls.add(to);
        expect(texts(header)).toEqual(names.filter(name => name !== failing));
        expect(errors()).toEqual([['MJX122', failing]]);
        expect(reported[0].message).toContain('initializeComponent');
        await to.dispose();
        await until(() => live.size === 0);
        expect(buttons(header)).toBe(0);
        expect([...live]).toEqual([]);
        expect(errors()).toEqual([['MJX122', failing]]);
    });

    test.each(cases)('%s throws, %s slot built after the sender: the others are in the slot and all of them go with the sender', async (failing, mode) => {
        const children = names.map(name => command(name));
        const to = sender(...children);
        page.controls.add(to);
        const failed = children[names.indexOf(failing)];
        failed.reState = () => { throw new Error(failing); };
        const header = slot(mode);
        expect(texts(header)).toEqual(expect.arrayContaining(names.filter(name => name !== failing)));
        expect(errors()).toEqual([['MJX123', failing]]);
        expect(reported[0].message).toContain('Symbol(slotRegistered)');
        await to.dispose();
        await until(() => live.size === 0);
        expect(buttons(header)).toBe(0);
        expect([...live]).toEqual([]);
    });

    test.each(modes)('a child added after the failure goes to the %s slot', async (mode) => {
        const header = slot(mode);
        const to = sender(command('Save'), command('Print', true));
        page.controls.add(to);
        to.controls.add(command('Close'));
        expect(texts(header)).toEqual(['Save', 'Close']);
        await to.dispose();
        await until(() => live.size === 0);
        expect(buttons(header)).toBe(0);
        expect([...live]).toEqual([]);
    });

    test('a slot built again after the failure gets the content of the sender', async () => {
        const first = slot('merge');
        const to = sender(command('Save'), command('Print', true));
        page.controls.add(to);
        await first.dispose();
        const second = slot('merge');
        to.controls.add(command('Close'));
        expect(texts(second)).toContain('Close');
        await to.dispose();
        expect(buttons(second)).toBe(0);
    });

    test.each([['before', true], ['after', false]] as const)('children given as childs, slot built %s the sender: one that throws is reported, the others are in the slot and all go with the sender', async (_when, first) => {
        let header = first ? slot('merge') : null;
        const children = names.map(name => command(name, first && name === 'Print'));
        const to = new TransportTo({ name: 'commands', childs: children } as any);
        page.controls.add(to);
        if (!first) children[1].reState = () => { throw new Error('Print'); };
        header ??= slot('merge');
        expect(texts(header)).toEqual(expect.arrayContaining(['Save', 'Close']));
        expect(errors()).toEqual([[first ? 'MJX122' : 'MJX123', 'Print']]);
        await to.dispose();
        await until(() => live.size === 0);
        expect([...live]).toEqual([]);
        expect(buttons(header)).toBe(0);
    });

    test('each child that throws is reported', async () => {
        const header = slot('merge');
        const to = sender(command('Save', true), command('Print'), command('Close', true));
        page.controls.add(to);
        expect(errors()).toEqual([['MJX122', 'Save'], ['MJX122', 'Close']]);
        expect(texts(header)).toEqual(['Print']);
        await to.dispose();
        await until(() => live.size === 0);
        expect([...live]).toEqual([]);
    });

    test('each child that throws is reported when the slot is built after the sender', async () => {
        const children = names.map(name => command(name));
        const to = sender(...children);
        page.controls.add(to);
        for (const child of [children[0], children[2]]) {
            const name = child.element!.textContent!;
            child.reState = () => { throw new Error(name); };
        }
        slot('merge');
        expect(errors()).toEqual([['MJX123', 'Save'], ['MJX123', 'Close']]);
        await to.dispose();
        await until(() => live.size === 0);
        expect([...live]).toEqual([]);
    });

    test.each(modes)('a child that throws while it is added to a sender with a %s slot throws to the caller and goes with the sender', async (mode) => {
        const header = slot(mode);
        const to = sender(command('Save'));
        page.controls.add(to);
        expect(() => to.controls.add(command('Print', true))).toThrow('Print');
        expect(texts(header)).toEqual(['Save']);
        await to.dispose();
        await until(() => live.size === 0);
        expect(buttons(header)).toBe(0);
        expect([...live]).toEqual([]);
    });

    test.each(modes)('a child that disposes itself while it is sent leaves nothing in the %s slot', async (mode) => {
        const header = slot(mode);
        const state = reactive({ label: 'Save' });
        let read = 0;
        const own: Component = command('Save', false, () => { void own.dispose(); });
        own.bindings.add('title', () => { read++; return state.label; });
        const to = sender(own, command('Print'));
        page.controls.add(to);
        await until(() => own.isDisposed);
        expect(texts(header)).toEqual(['Print']);
        expect(buttons(header)).toBe(1);
        const before = read;
        state.label = 'Save all';
        await tick();
        expect(read).toBe(before);
        await to.dispose();
        await until(() => live.size === 0);
        expect(buttons(header)).toBe(0);
        expect(reported).toEqual([]);
    });

    test.each(modes)('a child disposed by an earlier one while they are sent is not put in the %s slot', async (mode) => {
        const header = slot(mode);
        const print = command('Print');
        const to = sender(command('Save', false, () => { void print.dispose(); }), print, command('Close'));
        page.controls.add(to);
        expect(texts(header)).toEqual(['Save', 'Close']);
        await to.dispose();
        await until(() => live.size === 0);
        expect(buttons(header)).toBe(0);
        expect([...live]).toEqual([]);
    });

    test.each(cases)('the sender is disposed while %s is sent to a %s slot: nothing stays in the slot or alive', async (name, mode) => {
        const header = slot(mode);
        const to: TransportTo = sender(...names.map(each => command(each, false, () => { if (each === name) void to.dispose(); })));
        page.controls.add(to);
        await until(() => live.size === 0 && to.isDisposed);
        expect(buttons(header)).toBe(0);
        expect([...live]).toEqual([]);
        expect(reported).toEqual([]);
    });

    test.each(modes)('a child added later that disposes itself while it is sent leaves nothing in the %s slot', async (mode) => {
        const header = slot(mode);
        const to = sender(command('Save'));
        page.controls.add(to);
        const own: Component = command('Print', false, () => { void own.dispose(); });
        to.controls.add(own);
        await until(() => own.isDisposed);
        expect(texts(header)).toEqual(['Save']);
        expect(buttons(header)).toBe(1);
    });

    test.each(modes.flatMap(mode => [false, null, 0, ''].map(value => [value, mode] as const)))('children whose own _disposing field is %j go to the %s slot, sent first or added later', async (value, mode) => {
        const header = slot(mode);
        const own = (name: string) => Object.assign(command(name), { _disposing: value });
        const to = sender(own('Save'), own('Print'));
        page.controls.add(to);
        expect(texts(header)).toEqual(['Save', 'Print']);
        to.controls.add(own('Close'));
        expect(texts(header)).toEqual(names);
        await to.dispose();
        await until(() => live.size === 0);
        expect(buttons(header)).toBe(0);
        expect([...live]).toEqual([]);
        expect(reported).toEqual([]);
    });

    describe('a child with a leave transition', () => {
        let leaves: { child: Component; end: () => void; ended: boolean }[];
        beforeEach(() => { leaves = []; });

        const animated = (child: Component) => {
            child.motif.options.transition!.out({ keyframes: [{ opacity: 1 }, { opacity: 0 }], options: 1000 });
            (child.element as any).animate = () => {
                const animation: any = new EventTarget();
                const leave = { child, ended: false, end: () => { } };
                animation.finished = new Promise<void>(resolve => {
                    leave.end = () => {
                        if (leave.ended) return;
                        leave.ended = true;
                        animation.dispatchEvent(new Event('finish'));
                        resolve();
                    };
                });
                animation.finish = leave.end;
                animation.cancel = () => { leave.ended = true; animation.oncancel?.(); };
                leaves.push(leave);
                return animation;
            };
            return child;
        };
        const styled = (child: Component) => {
            const element = child.element as HTMLElement;
            child.motif.options.transition!.classes = { name: 'fade', duration: 1000 };
            leaves.push({ child, ended: false, end: () => { element.dispatchEvent(new Event('transitionend')); } });
            return child;
        };
        const running = async (child: Component) => {
            const leave = () => leaves.find(l => l.child === child);
            const element = child.element as HTMLElement;
            await until(() => !!leave() && (!child.motif.options.transition!.classes || element.classList.contains('fade-leave-to')));
            expect(leaves.filter(l => l.child === child)).toHaveLength(1);
            expect(leave()!.ended).toBe(false);
            return leave()!;
        };
        const items = (header: Component) => header.controls.items[0].controls.items as Component[];
        const ends = async (header: Component, child: Component, rest: string[]) => {
            (await running(child)).end();
            await until(() => child.isDisposed && buttons(header) === rest.length);
            expect(texts(header)).toEqual(rest);
            expect(buttons(header)).toBe(rest.length);
            expect(items(header).filter(c => c.isDisposed)).toHaveLength(0);
        };
        const kinds = [['animated', animated], ['styled with classes', styled]] as const;
        const whens = ['view', 'onBuilt', 'reState'] as const;
        const during = (when: typeof whens[number], name: string, act: (own: Component) => void) => {
            const child: Component = command(name, false, () => { if (when === 'view') act(child); });
            if (when === 'onBuilt') child.onBuilt = () => { act(child); };
            if (when === 'reState') {
                const reState = child.reState.bind(child);
                child.reState = () => { reState(); act(child); };
            }
            return child;
        };
        const times = kinds.flatMap(([kind, give]) => modes.flatMap(mode => whens.map(when => [kind, when, mode, give] as const)));

        test.each(times)('%s, disposed in its own %s: it leaves in the %s slot', async (_kind, when, mode, give) => {
            const header = slot(mode);
            const own = give(during(when, 'Save', c => { void c.dispose(); }));
            const to = sender(own, command('Print'));
            page.controls.add(to);
            expect(texts(header)).toEqual(['Save', 'Print']);
            await ends(header, own, ['Print']);
            await to.dispose();
            await until(() => buttons(header) === 0);
            expect(items(header)).toHaveLength(0);
            expect(reported).toEqual([]);
        });

        test.each(times)('%s, disposed in the %s of an earlier child: it leaves in the %s slot', async (_kind, when, mode, give) => {
            const header = slot(mode);
            const print = give(command('Print'));
            const to = sender(during(when, 'Save', () => { void print.dispose(); }), print, command('Close'));
            page.controls.add(to);
            expect(texts(header)).toEqual(names);
            await ends(header, print, ['Save', 'Close']);
            await to.dispose();
            await until(() => live.size === 0);
            expect(buttons(header)).toBe(0);
            expect([...live]).toEqual([]);
        });

        test.each(times)('%s, added later and disposed in its own %s: it leaves in the %s slot', async (_kind, when, mode, give) => {
            const header = slot(mode);
            const to = sender(command('Save'));
            page.controls.add(to);
            const own = give(during(when, 'Print', c => { void c.dispose(); }));
            to.controls.add(own);
            expect(texts(header).sort()).toEqual(['Print', 'Save']);
            await ends(header, own, ['Save']);
        });

        const slots = kinds.flatMap(([kind, give]) => modes.flatMap(mode => [true, false].map(second => [kind, mode, second ? 'registered next to the first one' : 'built again', give, second] as const)));

        test.each(slots)('%s, leaving while a %s slot is %s: it leaves in the new slot', async (_kind, mode, _how, give, second) => {
            const first = slot(mode);
            const children = names.map(name => command(name));
            const print = give(children[1]);
            const to = new TransportTo({ name: 'commands', childs: children } as any);
            page.controls.add(to);
            expect(texts(first)).toEqual(names);
            void print.dispose();
            await running(print);
            if (!second) page.controls.remove(first);
            const header = slot(mode);
            expect(texts(header)).toEqual(names);
            await ends(header, print, ['Save', 'Close']);
            await to.dispose();
            await until(() => live.size === 0);
            expect(buttons(header)).toBe(0);
            expect(reported).toEqual([]);
        });

        test.each(kinds.flatMap(([kind, give]) => modes.map(mode => [kind, mode, give] as const)))('%s, a second %s slot is built from its own onDisposing: it leaves in the new slot', async (_kind, mode, give) => {
            const first = slot(mode);
            let second: Component | undefined;
            const children = names.map(name => command(name));
            const print = give(children[1]);
            print.onDisposing = () => { second ??= slot(mode); };
            const to = new TransportTo({ name: 'commands', childs: children } as any);
            page.controls.add(to);
            expect(texts(first)).toEqual(names);
            void print.dispose();
            const header = second!;
            expect(texts(header)).toEqual(names);
            await running(print);
            await tick();
            expect(texts(header)).toEqual(names);
            expect(print.isDisposed).toBe(false);
            await ends(header, print, ['Save', 'Close']);
            await to.dispose();
            await until(() => live.size === 0);
            expect(buttons(header)).toBe(0);
            expect(buttons(first)).toBe(0);
            expect(reported).toEqual([]);
        });

        test.each(modes)('a second %s slot is built from onDisposing of a child whose dispose fails: it leaves the new slot', async (mode) => {
            const first = slot(mode);
            let second: Component | undefined;
            const print = animated(command('Print'));
            print.motif.setDisposable(() => { throw new Error('Print'); });
            print.onDisposing = () => { second ??= slot(mode); };
            const to = new TransportTo({ name: 'commands', childs: [command('Save'), print] } as any);
            page.controls.add(to);
            expect(texts(first)).toEqual(['Save', 'Print']);
            let failure: any;
            print.dispose().catch(e => { failure = e; });
            const leave = await running(print);
            expect(texts(second!)).toEqual(['Save', 'Print']);
            leave.end();
            await until(() => failure !== undefined && buttons(second!) === 1);
            expect(failure.message).toBe('Print');
            expect(texts(second!)).toEqual(['Save']);
        });

        test.each(modes)('a slot is removed and is gone before its children have left it: the next %s slot reports nothing', async (mode) => {
            const first = slot(mode);
            const children = names.map(name => command(name));
            const print = animated(children[1]);
            const to = new TransportTo({ name: 'commands', childs: children } as any);
            page.controls.add(to);
            const transport = first.controls.items[0];
            page.controls.remove(first);
            await until(() => transport.isDisposed && leaves.length === 1);
            expect(print.isDisposed).toBe(false);
            const header = slot(mode);
            expect(reported).toEqual([]);
            leaves[0].end();
            await until(() => print.isDisposed);
            expect(buttons(header)).toBe(0);
            expect(reported).toEqual([]);
        });

        test.each(modes)('a fragment child disposed by an earlier one while they are sent leaves nothing in the %s slot', async (mode) => {
            const header = slot(mode);
            const markers = () => (header.element as HTMLElement).innerHTML.match(/<!--/g)?.length ?? 0;
            const before = markers();
            const group = (motifFragment as any)({}) as Component;
            group.controls.add(command('Save'), command('Print'));
            group.motif.options.transition!.out({ keyframes: [{ opacity: 1 }, { opacity: 0 }], options: 1000 });
            const to = sender(command('Close', false, () => { void group.dispose(); }), group);
            page.controls.add(to);
            await until(() => group.isDisposed && buttons(header) === 1);
            expect(texts(header)).toEqual(['Close']);
            expect(buttons(header)).toBe(1);
            await until(() => live.size === 1);
            expect([...live]).toEqual(['Close']);
            expect(markers()).toBe(before);
        });

        test.each(modes)('the sender is disposed while the children are sent to a %s slot: they leave there and nothing stays', async (mode) => {
            const header = slot(mode);
            const children: Component[] = names.map(name => animated(command(name, false, () => { if (name === 'Print') void to.dispose(); })));
            const to: TransportTo = sender(...children);
            page.controls.add(to);
            expect(buttons(header)).toBe(3);
            for (const child of children) await running(child);
            for (const leave of leaves) leave.end();
            await until(() => live.size === 0 && buttons(header) === 0);
            expect([...live]).toEqual([]);
            expect(buttons(header)).toBe(0);
            expect(items(header)).toHaveLength(0);
            expect(reported).toEqual([]);
        });

        test.each(modes.flatMap(mode => ['no transition set', 'no css', 'no animation support'].map(how => [how, mode] as const)))('%s: a child whose leave is over at once does not stay in the %s slot', async (how, mode) => {
            const header = slot(mode);
            const own: Component = command('Save', false, () => { void own.dispose(); });
            const print = command('Print');
            for (const child of [own, print]) {
                const transition = child.motif.options.transition!;
                if (how === 'no css') transition.classes = { name: 'fade', css: false };
                if (how === 'no animation support') transition.out({ keyframes: [{ opacity: 1 }, { opacity: 0 }], options: 1000 });
            }
            const close = command('Close', false, () => { void print.dispose(); });
            const to = sender(own, close, print);
            page.controls.add(to);
            await until(() => own.isDisposed && print.isDisposed && buttons(header) === 1);
            expect(texts(header)).toEqual(['Close']);
            expect(buttons(header)).toBe(1);
            expect(items(header)).toHaveLength(1);
        });
    });

    test.each(modes)('a child without a transition that is disposed while it is sent is out of the %s slot at once', (mode) => {
        const header = slot(mode);
        const own: Component = command('Save', false, () => { void own.dispose(); });
        const close = command('Close');
        const to = sender(own, command('Print', false, () => { void close.dispose(); }), close);
        page.controls.add(to);
        expect(own.isDisposed || close.isDisposed).toBe(false);
        expect(texts(header)).toEqual(['Print']);
        expect(buttons(header)).toBe(1);
    });
});
