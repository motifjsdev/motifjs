/**
 * @jest-environment jsdom
 */
import { Application, Component, reactive } from '@motifx/core';

const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
const until = async (done: () => boolean) => { for (let i = 0; i < 400 && !done(); i++) await tick(5); };
const LEAVE = 40;

let app: Application;
let page: Component;
beforeEach(() => {
    app = Application.CreateBuilder().build();
    page = new Component('main');
    app.run(document.body.appendChild(document.createElement('div')), page);
});
afterEach(async () => {
    await app.dispose();
    document.body.innerHTML = '';
});

const texts = (c: Component) => Array.from((c.element as HTMLElement).children).map(e => e.textContent);
const traces = (c: Component) => Array.from((c.element as HTMLElement).childNodes).filter(n => n.nodeType === Node.COMMENT_NODE && n.textContent === 'h').length;
const item = (text: string) => {
    const c = new Component('li');
    (c.element as HTMLElement).textContent = text;
    return c;
};
const leaving = (c: Component) => {
    c.motif.options.transition!.out({ keyframes: [{ opacity: 1 }, { opacity: 0 }], options: LEAVE });
    (c.element as any).animate = () => {
        const animation: any = new EventTarget();
        animation.cancel = () => { };
        animation.finished = new Promise<void>(r => setTimeout(() => { animation.dispatchEvent(new Event('finish')); r(); }, LEAVE));
        return animation;
    };
    return c;
};
const settled = async (c: Component, count: number) => {
    await until(() => texts(c).length === count);
    await tick(LEAVE * 2);
};

describe('children that are already built in an x-chunk container', () => {
    test.each([[1, 2], [1, 3], [2, 2], [2, 3]])('x-chunk={%i}, out-in list: a row leaves while %i new rows arrive, and every new row is shown', async (chunk, count) => {
        const state = reactive({ items: [1, 2, 3, 4].map(id => ({ id })) });
        const ul = new Component('ul', { 'x-chunk': chunk, transition: { mode: 'out-in' } } as any);
        ul.bindings.list(() => state.items, (o: { id: number }) => leaving(item('r' + o.id)));
        page.controls.add(ul);
        await until(() => texts(ul).length === 4);
        state.items.shift();
        state.items.push(...[7, 8, 9].slice(0, count).map(id => ({ id })));
        const expected = ['r2', 'r3', 'r4', 'r7', 'r8', 'r9'].slice(0, 3 + count);
        await until(() => texts(ul).join() === expected.join());
        await tick(LEAVE * 2);
        expect(texts(ul)).toEqual(expected);
        expect(traces(ul)).toBe(0);
        state.items.push({ id: 10 });
        await until(() => texts(ul).includes('r10'));
        expect(texts(ul)).toEqual([...expected, 'r10']);
    });

    test('out-in: a child leaves while three children are added, and every added child is shown', async () => {
        const ul = new Component('ul', { 'x-chunk': 1, transition: { mode: 'out-in' } } as any);
        const first = leaving(item('k1'));
        ul.controls.add(first, leaving(item('k2')));
        page.controls.add(ul);
        await until(() => texts(ul).length === 2);
        ul.controls.remove(first);
        ul.controls.add(leaving(item('k7')), leaving(item('k8')), leaving(item('k9')));
        await until(() => texts(ul).join() === 'k2,k7,k8,k9');
        await tick(LEAVE * 2);
        expect(texts(ul)).toEqual(['k2', 'k7', 'k8', 'k9']);
        expect(traces(ul)).toBe(0);
    });

    test('children with a leave transition and hideStrategy detach that are shown together all return at once', async () => {
        const ul = new Component('ul', { 'x-chunk': 1 } as any);
        const children = ['k1', 'k2', 'k3'].map(text => leaving(item(text)));
        for (const child of children) child.motif.options.hideStrategy = 'detach';
        ul.controls.add(...children);
        page.controls.add(ul);
        await settled(ul, 3);
        children.forEach(child => { child.motif.hide(); });
        await settled(ul, 0);
        expect(texts(ul)).toEqual([]);
        children.forEach(child => { child.motif.show(); });
        expect(texts(ul)).toEqual(['k1', 'k2', 'k3']);
        await tick(LEAVE * 3);
        expect(texts(ul)).toEqual(['k1', 'k2', 'k3']);
        expect(children.map(child => child.isVisible)).toEqual([true, true, true]);
    });

    const built = async (make: (text: string) => Component) => {
        const from = new Component('ol');
        const children = ['k1', 'k2', 'k3'].map(make);
        from.controls.add(...children);
        page.controls.add(from);
        await tick();
        return { from, children };
    };

    test('children with a leave transition put in a container that is built later are built into it together', async () => {
        const { from, children } = await built(text => leaving(item(text)));
        children.forEach(child => { from.controls.silentDetach(child); });
        const ul = new Component('ul', { 'x-chunk': 1 } as any);
        ul.controls.add(...children);
        page.controls.add(ul);
        expect(texts(ul)).toEqual(['k1', 'k2', 'k3']);
        await tick(LEAVE * 3);
        expect(texts(ul)).toEqual(['k1', 'k2', 'k3']);
        expect(children.map(child => child.isVisible)).toEqual([true, true, true]);
    });

    test('children moved from another container arrive together and their visibility does not change', async () => {
        const seen: string[] = [];
        const { children } = await built(item);
        for (const child of children) child.onVisibilityChanged = () => { seen.push(child.element!.textContent!); };
        const ul = new Component('ul', { 'x-chunk': 1 } as any);
        page.controls.add(ul);
        ul.controls.add(...children);
        expect(texts(ul)).toEqual(['k1', 'k2', 'k3']);
        await tick(60);
        expect(texts(ul)).toEqual(['k1', 'k2', 'k3']);
        expect(seen).toEqual([]);
    });

    test('built children do not use up the first slice', async () => {
        const { children } = await built(item);
        const ul = new Component('ul', { 'x-chunk': 2 } as any);
        page.controls.add(ul);
        ul.controls.add(...children, item('n1'), item('n2'), item('n3'));
        expect(texts(ul)).toEqual(['k1', 'k2', 'k3', 'n1', 'n2']);
        expect(traces(ul)).toBe(1);
        await until(() => texts(ul).length === 6);
        expect(texts(ul)).toEqual(['k1', 'k2', 'k3', 'n1', 'n2', 'n3']);
    });
});
