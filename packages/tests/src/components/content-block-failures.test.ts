/**
 * @jest-environment jsdom
 */
import { Application, Component, ContentBlock, ContentBody, errorHandler } from '@motifx/core';

const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
const until = async (done: () => boolean) => { for (let i = 0; i < 400 && !done(); i++) await tick(5); };

describe('a child of ContentBlock that throws while it is built in the body', () => {
    let app: Application;
    let page: Component;
    let reported: any[];
    let off: () => void;
    let spies: jest.SpyInstance[];
    let live: Set<string>;

    beforeEach(() => {
        reported = [];
        live = new Set();
        off = errorHandler.addListener((e: any) => { reported.push(e); });
        spies = (['error', 'warn'] as const).map(level => jest.spyOn(console, level).mockImplementation(() => { }));
        app = Application.CreateBuilder().build();
        page = new Component('main');
        app.run(document.body.appendChild(document.createElement('div')), page);
    });
    afterEach(async () => {
        await app.dispose();
        off();
        spies.forEach(spy => { spy.mockRestore(); });
        document.body.innerHTML = '';
    });

    const names = ['Save', 'Print', 'Close'];
    const commands = (failing: string[]) => names.map(name => {
        const button = new Component('button');
        live.add(name);
        button.motif.setDisposable(() => { live.delete(name); });
        button.view = () => {
            if (failing.includes(name)) throw new Error(name);
            (button.element as HTMLElement).textContent = name;
            return null as any;
        };
        return button;
    });
    const body = () => {
        const footer = new Component('footer');
        footer.controls.add(new ContentBody({ name: 'commands' }));
        page.controls.add(footer);
        return footer;
    };
    const block = (failing: string[]) => new ContentBlock({ target: 'commands', childs: commands(failing) } as any);
    const texts = (c: Component) => Array.from((c.element as HTMLElement).querySelectorAll('button')).map(b => b.textContent).filter(Boolean);
    const buttons = (c: Component) => (c.element as HTMLElement).querySelectorAll('button').length;
    const errors = () => reported.map(e => [e.code, e.cause?.message]);

    test.each(names.map(name => [name]))('%s throws, block made before the body and built after it: the others are in the body and all of them go with the block', async (failing) => {
        const content = block([failing]);
        const footer = body();
        page.controls.add(content);
        expect(texts(footer)).toEqual(names.filter(name => name !== failing));
        expect(errors()).toEqual([['MJX122', failing]]);
        expect(reported[0].message).toContain('onConfigured');
        expect(content.controls.items).toEqual([]);
        await content.dispose();
        await until(() => live.size === 0);
        expect(buttons(footer)).toBe(0);
        expect([...live]).toEqual([]);
    });

    test('each child that throws is reported', () => {
        const content = block(['Save', 'Close']);
        const footer = body();
        page.controls.add(content);
        expect(errors()).toEqual([['MJX122', 'Save'], ['MJX122', 'Close']]);
        expect(texts(footer)).toEqual(['Print']);
    });

    test.each(names.map(name => [name]))('%s throws, block made after the body: the error goes to the caller and nothing stays in the body', async (failing) => {
        const footer = body();
        expect(() => block([failing])).toThrow(failing);
        await until(() => live.size === 0);
        expect(buttons(footer)).toBe(0);
        expect([...live]).toEqual([]);
        const next = block([]);
        page.controls.add(next);
        expect(texts(footer)).toEqual(names);
    });

    class OwnWorkFirst extends ContentBlock {
        subscriptions: (() => void)[] = [];
        onDisposing(sender: any, e: any) { this.subscriptions.forEach(off => off()); super.onDisposing(sender, e); }
    }
    class OwnWorkLast extends ContentBlock {
        subscriptions: (() => void)[] = [];
        onDisposing(sender: any, e: any) { super.onDisposing(sender, e); this.subscriptions.forEach(off => off()); }
    }

    test.each([
        ['before', OwnWorkFirst],
        ['after', OwnWorkLast],
    ])('a class that extends ContentBlock and does its own work %s super.onDisposing: only the error of the child is seen and nothing stays', async (_when, Block) => {
        const footer = body();
        expect(() => new Block({ target: 'commands', childs: commands(['Print']) } as any)).toThrow('Print');
        await until(() => live.size === 0);
        expect(buttons(footer)).toBe(0);
        expect([...live]).toEqual([]);
        expect(reported).toEqual([]);
        const next = new Block({ target: 'commands', childs: commands([]) } as any);
        page.controls.add(next);
        expect(texts(footer)).toEqual(names);
        await next.dispose();
        await until(() => live.size === 0);
        expect(buttons(footer)).toBe(0);
        expect(reported).toEqual([]);
    });
});
