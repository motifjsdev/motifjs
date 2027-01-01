/**
 * @jest-environment jsdom
 */
import { Application, Component, motifFragment } from '@motifx/core';

const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
const until = async (done: () => boolean) => { for (let i = 0; i < 200 && !done(); i++) await tick(5); };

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

const read = (node: Node): string => Array.from(node.childNodes)
    .map(n => n.nodeType === Node.COMMENT_NODE ? '' : n.nodeName === 'DIV' ? `(${read(n)})` : n.textContent).join('');
const seen = (c: Component) => read(c.element as Node);
const note = (text: string) => {
    const c = new Component('li');
    (c.element as HTMLElement).textContent = text;
    return c;
};
const fragment = (...children: Component[]) => {
    const f = (motifFragment as any)({}) as Component;
    f.controls.add(...children);
    return f;
};
const element = (tag: string, props: object, ...children: Component[]) => {
    const c = new Component(tag as any, props as any);
    c.controls.add(...children);
    return c;
};
const chunked = (chunk: number, ...children: Component[]) => element('ul', { 'x-chunk': chunk }, ...children);
const builtBefore = async (c: Component) => {
    const from = element('ol', {}, c);
    page.controls.add(from);
    await tick();
    from.controls.silentDetach(c);
};
const settled = async (c: Component, want: string) => {
    await until(() => seen(c) === want);
    await tick(80);
    expect(seen(c)).toBe(want);
};
const hooks = ['onConfigured', 'onBuilding', 'onBuilt'] as const;
const once = (c: Component, hook: typeof hooks[number], act: () => void) => {
    let done = false;
    (c as any)[hook] = () => { if (!done) { done = true; act(); } };
};

describe('a hook of a child rearranges its siblings while an x-chunk container is being built', () => {
    describe.each(hooks)('from %s', (hook) => {
        test.each([['a new', false], ['an already built', true]])('%s sibling is moved to another list: it stays there', async (_what, ready) => {
            const [a, b, c] = ['a', 'b', 'c'].map(note);
            if (ready) await builtBefore(b);
            const group = fragment(a, b, c);
            group.isWait = true;
            const ul = chunked(1, note('y'), group, note('z')), archive = element('ul', {});
            once(a, hook, () => { archive.controls.add(b); });
            page.controls.add(ul, archive);
            await settled(ul, 'yz');
            group.isWait = false;
            await settled(ul, 'yacz');
            expect(seen(archive)).toBe('b');
            expect(b.parent).toBe(archive);
            expect(group.controls.items).toEqual([a, c]);
        });

        test.each(['detach', 'silentDetach'] as const)('an already built sibling is taken out with %s: it does not come back', async (take) => {
            const [a, b, c] = ['a', 'b', 'c'].map(note);
            await builtBefore(c);
            const ul = chunked(2, a, b, c);
            once(a, hook, () => { void ul.controls[take](c); });
            page.controls.add(ul);
            await settled(ul, 'ab');
            expect(c.parent).toBeNull();
        });

        test('an already built sibling is moved to the end: it is shown there', async () => {
            const [a, b, c] = ['a', 'b', 'c'].map(note);
            await builtBefore(a);
            const ul = chunked(1, a, b, c);
            once(b, hook, () => { ul.controls.move(a, null); });
            page.controls.add(ul);
            await settled(ul, 'bca');
            expect(ul.controls.items).toEqual([b, c, a]);
        });

        test('an already built child of a div is moved to the x-chunk list around the div: it is shown there', async () => {
            const [a, b, c] = ['a', 'b', 'c'].map(note);
            await builtBefore(b);
            const box = element('div', {}, a, b, c);
            box.isWait = true;
            const ul = chunked(1, note('y'), box, note('z'));
            once(a, hook, () => { ul.controls.add(b); });
            page.controls.add(ul);
            await settled(ul, 'yz');
            box.isWait = false;
            await settled(ul, 'y(ac)zb');
            expect(b.parent).toBe(ul);
        });

        test('an already built child is moved to the x-chunk list around it while that list is being built: it is still on the page', async () => {
            const [a, b, c] = ['a', 'b', 'c'].map(note);
            await builtBefore(b);
            const ul = chunked(2, note('y'), fragment(a, b, c), note('z'));
            once(a, hook, () => { ul.controls.add(b); });
            page.controls.add(ul);
            await until(() => seen(ul).length === 5);
            await tick(80);
            expect(seen(ul).split('').sort().join('')).toBe('abcyz');
        });
    });
});

describe('a child is rearranged from a hook next to or into an x-chunk container', () => {
    const builtRows = async (names: string[]) => {
        const rows = names.map(note);
        const from = element('ol', {}, ...rows);
        page.controls.add(from);
        await tick();
        for (const row of rows) from.controls.silentDetach(row);
        return rows;
    };

    test.each([1, 2])('x-chunk={%i}: an already built child is on the page in its onActivated and keeps the focus', async (chunk) => {
        const rows = await builtRows(['a', 'b', 'c']);
        const last = rows[2], box = last.element as HTMLElement, connected: boolean[] = [];
        box.tabIndex = 0;
        last.onActivated = () => { connected.push(box.isConnected); box.focus(); };
        const ul = chunked(chunk, ...rows);
        page.controls.add(ul);
        await settled(ul, 'abc');
        expect(connected).toEqual([true]);
        expect(document.activeElement).toBe(box);
    });

    test.each([
        ['itself to the start', 'cab', (ul: Component, rows: Component[]) => ul.controls.move(rows[2], rows[0])],
        ['a sibling to the end', 'bca', (ul: Component, rows: Component[]) => ul.controls.add(rows[0])],
    ])('an already built child moves %s in its onActivated: every row is shown, in the new order', async (_what, want, act) => {
        const rows = await builtRows(['a', 'b', 'c']);
        const ul = chunked(1, ...rows);
        let done = false;
        rows[2].onActivated = () => { if (!done) { done = true; act(ul, rows); } };
        page.controls.add(ul);
        await settled(ul, want);
        expect(ul.controls.items.map(c => c.element?.textContent).join('')).toBe(want);
    });

    test.each([['plain', {}], ['x-chunk', { 'x-chunk': 2 }]])('a new child of a %s list moves itself to a full x-chunk list in its onBuilt: it is shown there alone', async (_kind, props) => {
        const archive = chunked(1, note('x'), note('y'));
        const [a, b] = ['a', 'b'].map(note);
        b.onBuilt = () => { archive.controls.add(b); };
        const list = element('ul', props, a, b);
        page.controls.add(element('section', {}, archive, list));
        await settled(archive, 'xyb');
        expect(seen(list)).toBe('a');
        expect(b.parent).toBe(archive);
    });
});
