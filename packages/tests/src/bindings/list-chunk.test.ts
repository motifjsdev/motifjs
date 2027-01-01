/**
 * @jest-environment jsdom
 */
import { Application, Component, Frame, errorHandler, motifFragment, reactive } from '@motifx/core';

const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
const until = async (done: () => boolean, ms = 3000) => {
    const start = Date.now();
    while (!done()) {
        if (Date.now() - start > ms) throw new Error('timeout');
        await tick(5);
    }
};

type Note = { id: number; title: string };
const notes = (count: number): Note[] => Array.from({ length: count }, (_, i) => ({ id: i, title: 'n' + i }));

class Row extends Component<HTMLLIElement> {
    mounted = 0;
    constructor(public note: Note, public index: number) {
        super('li');
        (this.element as HTMLLIElement).textContent = note.title;
    }
    onMounted() { this.mounted++; }
}

let app: Application;
let host: HTMLElement;
beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    app = Application.CreateBuilder().build();
});
afterEach(async () => {
    await app.dispose();
    document.body.innerHTML = '';
});

const texts = (el: Element) => [...el.querySelectorAll('li')].map(c => c.textContent);
const comments = (el: Element) => [...el.childNodes].filter(n => n.nodeType === Node.COMMENT_NODE).length;

function mountList(chunk: number, state: { items: Note[] }, render?: (n: Note, i: number) => Component) {
    const ul = new Component('ul', { 'x-chunk': chunk });
    let renders = 0;
    const rows: Row[] = [];
    ul.bindings.list(() => state.items, (n: Note, i: number) => { renders++; const r = render ? render(n, i) : new Row(n, i); if (r instanceof Row) rows.push(r); return r; });
    app.run(host, ul);
    return { ul: ul.element as HTMLUListElement, renders: () => renders, rows, component: ul };
}

describe('list binding under x-chunk: rows are created lazily, a chunk per frame', () => {
    test('the first chunk renders with the list, the rest are created frame by frame in order', async () => {
        const state = reactive({ items: notes(7) });
        const list = mountList(2, state);
        expect(texts(list.ul)).toEqual(['n0', 'n1']);
        expect(list.renders()).toBe(2);
        const markers = comments(list.ul) - 5;
        expect(markers).toBeGreaterThanOrEqual(0);
        await until(() => list.ul.querySelectorAll('li').length === 7);
        expect(texts(list.ul)).toEqual(['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6']);
        expect(list.renders()).toBe(7);
        expect(comments(list.ul)).toBe(markers);
        await until(() => list.rows.every(r => r.mounted === 1));
    });

    test('an item removed while its row is pending is never rendered', async () => {
        const state = reactive({ items: notes(6) });
        const list = mountList(2, state);
        state.items.splice(4, 1);
        await until(() => list.ul.querySelectorAll('li').length === 5);
        expect(texts(list.ul)).toEqual(['n0', 'n1', 'n2', 'n3', 'n5']);
        expect(list.renders()).toBe(5);
    });

    test('replacing the array while rows are pending drops the old pending rows and chunks the new ones', async () => {
        const state = reactive({ items: notes(6) });
        const list = mountList(2, state);
        expect(list.renders()).toBe(2);
        const fresh = Array.from({ length: 5 }, (_, i) => ({ id: 100 + i, title: 'f' + i }));
        state.items = fresh;
        await until(() => list.ul.querySelectorAll('li').length === 5);
        expect(texts(list.ul)).toEqual(['f0', 'f1', 'f2', 'f3', 'f4']);
        expect(list.renders()).toBe(7);
        expect(list.ul.querySelectorAll('li').length).toBe(5);
    });

    test('a reorder while rows are pending keeps item identity and ends in the new order', async () => {
        const state = reactive({ items: notes(5) });
        const list = mountList(2, state);
        state.items.reverse();
        await until(() => list.ul.querySelectorAll('li').length === 5);
        expect(texts(list.ul)).toEqual(['n4', 'n3', 'n2', 'n1', 'n0']);
        expect(list.renders()).toBe(5);
    });

    test('an index-sensitive renderer gets the current index when its row is created', async () => {
        const state = reactive({ items: notes(5) });
        const list = mountList(1, state, (n, i) => { const r = new Row(n, i); (r.element as HTMLElement).textContent = n.title + '@' + i; return r; });
        state.items.shift();
        await until(() => list.ul.querySelectorAll('li').length === 4);
        expect(texts(list.ul)).toEqual(['n1@0', 'n2@1', 'n3@2', 'n4@3']);
    });

    test('a primitive list is chunked the same way', async () => {
        const state = reactive({ items: ['a', 'b', 'c', 'd'] as any[] });
        const ul = new Component('ul', { 'x-chunk': 2 });
        ul.bindings.list(() => state.items, (s: string) => { const li = new Component('li'); (li.element as HTMLElement).textContent = s; return li; });
        app.run(host, ul);
        const el = ul.element as HTMLUListElement;
        expect(texts(el)).toEqual(['a', 'b']);
        await until(() => el.querySelectorAll('li').length === 4);
        expect(texts(el)).toEqual(['a', 'b', 'c', 'd']);
    });

    test('without x-chunk every row renders at once, as before', () => {
        const state = reactive({ items: notes(6) });
        const list = mountList(0, state);
        expect(list.renders()).toBe(6);
        expect(texts(list.ul)).toHaveLength(6);
    });

    test('items pushed later get a fresh budget and the rest follow', async () => {
        const state = reactive({ items: notes(2) });
        const list = mountList(2, state);
        await tick(0);
        state.items.push(...notes(5).slice(2));
        await tick(0);
        expect(list.renders()).toBe(4);
        await until(() => list.ul.querySelectorAll('li').length === 5);
        expect(texts(list.ul)).toEqual(['n0', 'n1', 'n2', 'n3', 'n4']);
    });

    test('rows land in their place when the list changes between frames, and no trace is left behind', async () => {
        const state = reactive({ items: notes(12) });
        const list = mountList(2, state);
        await until(() => list.renders() >= 4);
        state.items.unshift({ id: 100, title: 'a' }, { id: 101, title: 'b' });
        state.items.splice(6, 2);
        state.items.reverse();
        const expected = () => state.items.map(n => n.title);
        await until(() => list.ul.querySelectorAll('li').length === state.items.length);
        expect(texts(list.ul)).toEqual(expected());
        state.items.push({ id: 102, title: 'c' }, { id: 103, title: 'd' }, { id: 104, title: 'e' });
        state.items.splice(1, 0, { id: 105, title: 'f' });
        await until(() => list.ul.querySelectorAll('li').length === state.items.length);
        expect(texts(list.ul)).toEqual(expected());
        const plain = mountList(0, reactive({ items: notes(3) }));
        expect(comments(list.ul)).toBe(comments(plain.ul));
    });

    test('a row that is hidden or waiting when its turn comes keeps its place', async () => {
        const flags = reactive({ show: false, ready: false });
        const state = reactive({ items: notes(6) });
        const list = mountList(1, state, (n) => {
            const props: any = n.id === 3 ? { 'x-display': () => flags.show } : n.id === 4 ? { 'x-wait': () => !flags.ready } : {};
            const li = new Component('li', props);
            (li.element as HTMLElement).textContent = n.title;
            return li as any;
        });
        await until(() => list.renders() === 6 && list.ul.querySelectorAll('li').length === 4);
        expect(texts(list.ul)).toEqual(['n0', 'n1', 'n2', 'n5']);
        flags.show = true;
        await until(() => list.ul.querySelectorAll('li').length === 5);
        expect(texts(list.ul)).toEqual(['n0', 'n1', 'n2', 'n3', 'n5']);
        flags.ready = true;
        await until(() => list.ul.querySelectorAll('li').length === 6);
        expect(texts(list.ul)).toEqual(['n0', 'n1', 'n2', 'n3', 'n4', 'n5']);
    });

    test('without a number the first 100 rows render with the list and the rest follow', async () => {
        const state = reactive({ items: notes(260) });
        const ul = new Component('ul', { 'x-chunk': true });
        let renders = 0;
        ul.bindings.list(() => state.items, (n: Note, i: number) => { renders++; return new Row(n, i); });
        app.run(host, ul);
        const el = ul.element as HTMLUListElement;
        expect(renders).toBe(100);
        expect(el.querySelectorAll('li').length).toBe(100);
        await until(() => el.querySelectorAll('li').length === 260);
        expect(renders).toBe(260);
        expect(texts(el)).toEqual(state.items.map(n => n.title));
    });

    test('rows created in a frame are built in that frame, none is put off again', async () => {
        const state = reactive({ items: notes(40) });
        const list = mountList(2, state);
        await until(() => list.renders() > 2);
        expect(list.ul.querySelectorAll('li').length).toBe(list.renders());
        await until(() => list.renders() === 40);
        expect(list.ul.querySelectorAll('li').length).toBe(40);
        expect(texts(list.ul)).toEqual(state.items.map(n => n.title));
    });

    test('a row that throws on its turn is reported as MJX130 and tried again on the next list update', async () => {
        const errors: string[] = [];
        const spy = jest.spyOn(console, 'error').mockImplementation((...args: any[]) => { errors.push(args.map(String).join(' ')); });
        try {
            const state = reactive({ items: notes(6), bad: 4 });
            const list = mountList(2, state, (n) => {
                if (n.id === state.bad) throw new Error('row ' + n.id);
                return new Row(n, 0);
            });
            await until(() => list.ul.querySelectorAll('li').length === 5);
            expect(texts(list.ul)).toEqual(['n0', 'n1', 'n2', 'n3', 'n5']);
            expect(errors.some(e => e.includes('MJX130'))).toBe(true);
            state.bad = -1;
            state.items.push({ id: 6, title: 'n6' });
            await until(() => list.ul.querySelectorAll('li').length === 7);
            expect(texts(list.ul)).toEqual(['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6']);
            const plain = mountList(0, reactive({ items: notes(2) }));
            expect(comments(list.ul)).toBe(comments(plain.ul));
        } finally {
            spy.mockRestore();
        }
    });

    test('a primitive row that throws on its turn is tried again on the next list update', async () => {
        const spy = jest.spyOn(console, 'error').mockImplementation(() => { });
        try {
            const state = reactive({ items: ['a', 'b', 'c', 'd', 'e'] as string[], bad: 'd' });
            const ul = new Component('ul', { 'x-chunk': 2 });
            ul.bindings.list(() => state.items, (s: string) => {
                if (s === state.bad) throw new Error('row ' + s);
                const li = new Component('li'); (li.element as HTMLElement).textContent = s; return li;
            });
            app.run(host, ul);
            const el = ul.element as HTMLUListElement;
            await until(() => el.querySelectorAll('li').length === 4);
            expect(texts(el)).toEqual(['a', 'b', 'c', 'e']);
            state.bad = '';
            state.items.push('f');
            await until(() => el.querySelectorAll('li').length === 6);
            expect(texts(el)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
        } finally {
            spy.mockRestore();
        }
    });

    describe('a row that throws while it is built on its turn', () => {
        let live: Set<Component>;
        let errors: string[];
        let spy: jest.SpyInstance;
        const card = (state: { bad: any[]; title: string }, reads: any[] = []) => (item: any) => {
            const key = typeof item === 'object' ? item.id : item;
            const li = new Component('li', { title: () => { reads.push(key); return state.title; } } as any);
            live.add(li);
            li.motif.setDisposable(() => { live.delete(li); });
            li.view = (): any => {
                if (state.bad.includes(key)) throw new Error('row ' + key);
                (li.element as HTMLElement).textContent = typeof item === 'object' ? item.title : item;
                return null;
            };
            return li;
        };
        const codes = () => errors.flatMap(e => e.match(/MJX\d+(?=:)/) ?? []);

        beforeEach(() => {
            live = new Set();
            errors = [];
            spy = jest.spyOn(console, 'error').mockImplementation((...args: any[]) => { errors.push(args.map(String).join(' ')); });
        });
        afterEach(() => { spy.mockRestore(); });

        test.each([
            ['objects', notes(7), { id: 7, title: 'n7' }, 4, ['n0', 'n1', 'n2', 'n3', 'n5', 'n6']],
            ['primitives', ['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6'], 'n7', 'n4', ['n0', 'n1', 'n2', 'n3', 'n5', 'n6']],
        ])('is disposed, does not stop the others and comes back on the next list update (%s)', async (_kind, items: any[], next: any, bad: any, built: string[]) => {
            const state = reactive({ items, bad: [bad], title: 'a' });
            const reads: any[] = [];
            const list = mountList(2, state as any, card(state, reads) as any);
            await until(() => texts(list.ul).includes('n6'));
            expect(texts(list.ul)).toEqual(built);
            expect(codes()).toEqual(['MJX130']);
            expect(live.size).toBe(6);
            reads.length = 0;
            state.title = 'b';
            await until(() => reads.length >= 6);
            expect(reads).not.toContain(bad);
            state.bad = [];
            state.items.push(next);
            await until(() => texts(list.ul).length === 8);
            expect(texts(list.ul)).toEqual(['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7']);
            expect(live.size).toBe(8);
            expect(codes()).toEqual(['MJX130']);
            const plain = mountList(0, reactive({ items: notes(2) }));
            expect(comments(list.ul)).toBe(comments(plain.ul));
            await list.component.dispose();
            await until(() => live.size === 0);
        });

        test('comes back as well when two lists share the element', async () => {
            const state = reactive({ a: notes(3), b: notes(6).slice(3), bad: [2, 3], title: 'a' });
            const ul = new Component('ul', { 'x-chunk': 2 });
            ul.bindings.list(() => state.a, card(state));
            ul.bindings.list(() => state.b, card(state));
            app.run(host, ul);
            const el = ul.element as HTMLUListElement;
            await until(() => texts(el).length === 4 && codes().length === 2);
            expect(texts(el)).toEqual(['n0', 'n1', 'n4', 'n5']);
            expect(codes()).toEqual(['MJX130', 'MJX130']);
            expect(live.size).toBe(4);
            state.bad = [];
            state.a.push({ id: 6, title: 'n6' });
            state.b.push({ id: 7, title: 'n7' });
            await until(() => texts(el).length === 8);
            expect(texts(el)).toEqual(['n0', 'n1', 'n2', 'n6', 'n3', 'n4', 'n5', 'n7']);
            expect(live.size).toBe(8);
        });

        test('stays as it is when the application made it', async () => {
            const state = reactive({ items: notes(5), bad: [3], title: 'a' });
            const rows = notes(5).map(card(state));
            new Component('div').controls.add(...rows);
            const list = mountList(2, state as any, ((n: Note) => rows[n.id]) as any);
            await until(() => texts(list.ul).includes('n4'));
            expect(texts(list.ul)).toEqual(['n0', 'n1', 'n2', 'n4']);
            expect(codes()).toEqual(['MJX130']);
            expect(rows.map(r => r.isDisposed)).toEqual([false, false, false, false, false]);
        });
    });

    describe('a fragment row with a child that throws on its turn', () => {
        type State = { items: { id: number }[]; bad: string[] };
        let live: Set<string>;
        let tried: string[];
        let errors: string[];
        let spy: jest.SpyInstance;
        const codes = () => errors.flatMap(e => e.match(/MJX\d+(?=:)/) ?? []);
        const fragment = (...children: Component[]) => {
            const row = (motifFragment as any)({});
            row.controls.add(...children);
            return row as Component;
        };
        const cell = (state: State, text: string, tag = 'li') => {
            const c = new Component(tag);
            live.add(text);
            c.motif.setDisposable(() => { live.delete(text); });
            c.view = (): any => {
                tried.push(text);
                if (state.bad.includes(text)) throw new Error('cell ' + text);
                (c.element as HTMLElement).textContent = text;
                return null;
            };
            return c;
        };
        const mountRows = (chunk: number, state: State, row: (item: any) => Component) => {
            const ul = new Component('ul', { 'x-chunk': chunk });
            ul.bindings.list(() => state.items, row);
            app.run(host, ul);
            return ul;
        };
        const settled = async (ul: Component, last: string) => {
            await until(() => texts(ul.element as HTMLElement).includes(last));
            return ul.element as HTMLUListElement;
        };
        const ids = (...list: number[]) => list.map(id => ({ id }));

        beforeEach(() => {
            live = new Set();
            tried = [];
            errors = [];
            spy = jest.spyOn(console, 'error').mockImplementation((...args: any[]) => { errors.push(args.map(String).join(' ')); });
        });
        afterEach(() => { spy.mockRestore(); });

        const frame = (child: Component) => { const f = new Frame(); f.controls.add(child); return f as Component; };
        const branch = (child: Component) => {
            const owner = fragment();
            owner.bindings.ternary(() => true, (f: Frame) => f.navigate(child), () => null);
            return owner;
        };

        test.each([
            ['the row itself', 1, 1, (c: Component) => c],
            ['the row itself', 4, 2, (c: Component) => c],
            ['a fragment in the row', 1, 1, (c: Component) => fragment(c)],
            ['a fragment in the row', 4, 2, (c: Component) => fragment(c)],
            ['a fragment in a fragment in the row', 1, 1, (c: Component) => fragment(fragment(c))],
            ['a frame in the row', 1, 1, frame],
            ['a branch in the row', 1, 1, branch],
        ])('is removed whole and comes back whole in its place: a child of %s, x-chunk %i, row %i', async (_where, chunk, bad, wrap) => {
            const cells = (...list: number[]) => list.flatMap(n => ['a' + n, 'b' + n, 'c' + n]);
            const others = [1, 2, 3].filter(n => n !== bad);
            const row = (state: State) => (o: { id: number }) => fragment(cell(state, 'a' + o.id), wrap(cell(state, 'b' + o.id)), cell(state, 'c' + o.id));
            const state = reactive({ items: ids(1, 2, 3), bad: ['b' + bad] });
            const el = await settled(mountRows(chunk, state, row(state)), 'c3');
            await until(() => codes().length > 0 && texts(el).length === 6);
            expect(texts(el)).toEqual(cells(...others));
            expect(codes()).toEqual(['MJX130']);
            await until(() => live.size === 6);
            const kept = [...el.querySelectorAll('li')];
            const plain = reactive({ items: ids(1, 2, 3), bad: ['b' + bad] });
            const same = await settled(mountRows(0, plain, row(plain)), 'c3');
            expect(el.innerHTML).toBe(same.innerHTML);
            state.bad = plain.bad = [];
            state.items.push({ id: 4 });
            plain.items.push({ id: 4 });
            await settled({ element: same } as any, 'c4');
            await until(() => texts(el).length === 12);
            expect(texts(el)).toEqual(cells(1, 2, 3, 4));
            expect([...el.querySelectorAll('li')].filter(li => kept.includes(li))).toEqual(kept);
            expect(el.innerHTML).toBe(same.innerHTML);
            expect(codes().filter(code => code === 'MJX130')).toEqual(['MJX130']);
        });

        test('its other waiting children are not built, also while the row is still being disposed', async () => {
            const state = reactive({ items: ids(1, 2), bad: ['b1', 'c1'] });
            let leave = () => { };
            const el = await settled(mountRows(1, state, (o) => {
                const head = cell(state, 'a' + o.id);
                if (state.bad.length && o.id === 1) {
                    const dispose = head.disposeAsync;
                    head.disposeAsync = async (...args: any[]) => { await new Promise<void>(r => { leave = r; }); return (dispose as any).apply(head, args); };
                }
                const row = fragment(head, cell(state, 'b' + o.id), cell(state, 'c' + o.id));
                row.bindings.list(() => ['x', 'y'], (name: string) => fragment(cell(state, o.id + name + 1), cell(state, o.id + name + 2)));
                row.controls.add(cell(state, 'd' + o.id));
                return row;
            }), 'd2');
            await until(() => codes().length > 0);
            state.bad = [];
            state.items.push({ id: 3 });
            await until(() => texts(el).includes('d3') && tried.includes('d1'));
            expect(tried.filter(text => text === 'b1')).toEqual(['b1', 'b1']);
            expect(tried.filter(text => ['c1', '1x1', '1x2', 'd1'].includes(text))).toEqual(['c1', '1x1', '1x2', 'd1']);
            expect(codes()).toEqual(['MJX130']);
            leave();
            await until(() => texts(el).length === 24);
            expect(texts(el)).toEqual([1, 2, 3].flatMap(n => ['a' + n, 'b' + n, 'c' + n, n + 'x1', n + 'x2', n + 'y1', n + 'y2', 'd' + n]));
        });

        test('a waiting child taken out of the row that failed is built in its new place', async () => {
            const state = reactive({ items: ids(1, 2), bad: ['b1'] });
            const rows: Component[] = [];
            let waiting: Component | undefined;
            spy.mockImplementation((...args: any[]) => {
                errors.push(args.map(String).join(' '));
                rows[1].controls.add(waiting!);
            });
            const ul = mountRows(1, state, (o) => {
                const head = cell(state, 'a' + o.id);
                if (o.id === 1) head.disposeAsync = () => new Promise<void>(() => { });
                const last = cell(state, 'c' + o.id);
                waiting ??= last;
                rows.push(fragment(head, cell(state, 'b' + o.id), last));
                return rows[rows.length - 1];
            });
            const el = await settled(ul, 'c1');
            expect(texts(el)).toEqual(['a2', 'b2', 'c2', 'c1']);
            expect(codes()).toEqual(['MJX130']);
        });

        test.each([
            ['the waiting child', (row: Component) => row.controls.items[2]],
            ['a fragment that holds it', (row: Component) => row.controls.items[1]],
        ])('a complete row that takes over %s stays when the child throws there', async (what, pick) => {
            const held = what !== 'the waiting child';
            const state = reactive({ items: ids(1, 2), bad: ['c2'] });
            const rows: Component[] = [];
            const ul = mountRows(4, state, (o) => {
                const last = cell(state, 'c' + o.id);
                rows.push(held ? fragment(cell(state, 'a' + o.id), fragment(cell(state, 'b' + o.id), last)) : fragment(cell(state, 'a' + o.id), cell(state, 'b' + o.id), last));
                return rows[rows.length - 1];
            });
            const el = ul.element as HTMLUListElement;
            expect(texts(el)).toEqual(['a1', 'b1', 'c1', 'a2']);
            rows[0].controls.add(pick(rows[1]));
            await until(() => codes().length > 0 && texts(el).length === 5);
            expect(texts(el)).toEqual(held ? ['a1', 'b1', 'c1', 'b2', 'a2'] : ['a1', 'b1', 'c1', 'a2', 'b2']);
            expect(codes()).toEqual(['MJX130']);
            expect(rows.map(row => row.isDisposed)).toEqual([false, false]);
        });

        test.each([
            ['b1', 1, 'the turn that made it', false],
            ['c1', 2, 'the turn that made it', false],
            ['b1', 1, 'a later turn', true],
            ['c1', 2, 'a later turn', true],
        ])('the row is removed whole when the application lets waiting %s (child %i) go in %s, and the error goes to the application', async (bad, at, _when, later) => {
            const state = reactive({ items: ids(1, 2), bad: [bad] });
            const rows: Component[] = [];
            const ul = mountRows(1, state, (o) => {
                rows.push(fragment(cell(state, 'a' + o.id), cell(state, 'b' + o.id), cell(state, 'c' + o.id)));
                return rows[rows.length - 1];
            });
            if (later) {
                await Promise.resolve();
                await Promise.resolve();
            }
            expect(() => { rows[0].controls.items[at].isWait = false; }).toThrow('cell ' + bad);
            const el = await settled(ul, 'c2');
            expect(texts(el)).toEqual(['a2', 'b2', 'c2']);
            state.bad = [];
            state.items.push({ id: 3 });
            await until(() => texts(el).length === 9);
            expect(texts(el)).toEqual([1, 2, 3].flatMap(n => ['a' + n, 'b' + n, 'c' + n]));
            expect(codes()).toEqual([]);
        });

        test.each([
            ['its render function', 'at the end', [1, 2, 3]],
            ['its render function', 'at both ends', [9, 1, 2, 3]],
            ['a part of it that is built', 'at the end', [1, 2, 3]],
            ['a part of it that is built', 'at both ends', [9, 1, 2, 3]],
        ])('the row is removed whole when %s lets its waiting child go while the list is updated with new rows %s', async (where, _ends, order) => {
            const state = reactive({ items: ids(1, 2), bad: ['c1'] });
            const waiting: Component[] = [];
            const thrown: string[] = [];
            const letGo = () => {
                if (!state.bad.length || thrown.length) return;
                try { waiting[1].isWait = false; } catch (e) { thrown.push((e as Error).message); }
            };
            const ul = mountRows(2, state, (o) => {
                const head = cell(state, 'a' + o.id);
                const child = waiting[o.id] = cell(state, 'c' + o.id);
                if (o.id === 3 && where === 'its render function') letGo();
                if (o.id === 3 && where !== 'its render function') head.onBuilt = letGo;
                return fragment(head, cell(state, 'b' + o.id), child);
            });
            const el = ul.element as HTMLUListElement;
            const marks = () => [...el.childNodes].filter(n => n.nodeType === Node.COMMENT_NODE).length;
            await Promise.resolve();
            const [one, two] = state.items;
            state.items = order.map(id => id === 1 ? one : id === 2 ? two : { id });
            const parts = (list: number[]) => list.flatMap(n => ['a' + n, 'b' + n, 'c' + n]);
            const rest = order.filter(id => id !== 1);
            await until(() => texts(el).length === rest.length * 3);
            expect(thrown).toEqual(['cell c1']);
            expect(texts(el)).toEqual(parts(rest));
            expect(marks()).toBe(2 + rest.length * 2);
            state.bad = [];
            state.items = [...state.items];
            await until(() => texts(el).length === order.length * 3);
            expect(texts(el)).toEqual(parts(order));
            expect(marks()).toBe(2 + order.length * 2);
            state.items = [];
            await until(() => texts(el).length === 0);
            expect(marks()).toBe(2);
            expect(codes()).toEqual([]);
        });

        test('a child of the container that throws when the application lets it in is not built again on its turn, and the ones after it still are', async () => {
            const state = reactive({ items: [], bad: ['b'] }) as State;
            const ul = new Component('ul', { 'x-chunk': 1 });
            app.run(host, ul);
            const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(text => cell(state, text));
            ul.controls.add(a, b, c, d);
            expect(() => { b.isWait = false; }).toThrow('cell b');
            const el = await settled(ul, 'd');
            expect(texts(el)).toEqual(['a', 'c', 'd']);
            expect(tried).toEqual(['a', 'b', 'c', 'd']);
            expect(codes()).toEqual([]);
        });

        test('a row the application had put on wait itself can be let in again after it throws', async () => {
            const state = reactive({ items: ids(1, 2, 3), bad: ['r2'] });
            const rows: Component[] = [];
            const el = mountRows(0, state, (o) => {
                const row = cell(state, 'r' + o.id);
                row.isWait = o.id === 2;
                rows.push(row);
                return row;
            }).element as HTMLUListElement;
            expect(texts(el)).toEqual(['r1', 'r3']);
            expect(() => { rows[1].isWait = false; }).toThrow('cell r2');
            expect(rows[1].isDisposed).toBe(false);
            state.bad = [];
            rows[1].isWait = false;
            expect(texts(el)).toEqual(['r1', 'r2', 'r3']);
            expect(rows).toHaveLength(3);
        });

        test('a row that throws while it takes its place leaves no trace behind', async () => {
            const state = reactive({ items: ids(1, 2, 3, 4), bad: ['b2', 'b3'] });
            const row = (o: { id: number }) => fragment(cell(state, 'a' + o.id), cell(state, 'b' + o.id));
            const el = await settled(mountRows(1, state, row), 'b4');
            await until(() => texts(el).length === 4);
            const traces = () => [...el.childNodes].filter(n => n.nodeType === Node.COMMENT_NODE && n.textContent === 'h').length;
            expect(texts(el)).toEqual(['a1', 'b1', 'a4', 'b4']);
            expect(codes()).toEqual(['MJX130', 'MJX130']);
            expect(traces()).toBe(0);
            state.bad = [];
            state.items.push({ id: 5 });
            await until(() => texts(el).length === 10);
            expect(texts(el)).toEqual([1, 2, 3, 4, 5].flatMap(n => ['a' + n, 'b' + n]));
            expect(traces()).toBe(0);
            state.items.length = 0;
            await until(() => texts(el).length === 0);
            expect(traces()).toBe(0);
        });

        test('takes only the inner row with it when the list is inside a fragment row', async () => {
            const state = reactive({ items: ids(1, 2), bad: ['1y2'] });
            const inner = reactive({ items: ['x', 'y', 'z'] });
            const el = await settled(mountRows(4, state, (o) => {
                const row = fragment(cell(state, 'head' + o.id));
                row.bindings.list(() => inner.items, (name: string) => fragment(cell(state, o.id + name + 1), cell(state, o.id + name + 2)));
                return row;
            }), '2z2');
            expect(texts(el)).toEqual(['head1', '1x1', '1x2', '1z1', '1z2', 'head2', '2x1', '2x2', '2y1', '2y2', '2z1', '2z2']);
            expect(codes()).toEqual(['MJX130']);
            state.bad = [];
            inner.items.push('w');
            await until(() => texts(el).length === 18);
            expect(texts(el)).toEqual([1, 2].flatMap(n => ['head' + n, ...['x', 'y', 'z', 'w'].flatMap(name => [n + name + 1, n + name + 2])]));
            expect(tried.filter(t => t.startsWith('head'))).toEqual(['head1', 'head2']);
        });

        test('stays as it is when the application made the row', async () => {
            const state = reactive({ items: ids(0, 1, 2), bad: ['b0'] });
            const rows = [0, 1, 2].map(n => fragment(cell(state, 'a' + n), cell(state, 'b' + n), cell(state, 'c' + n)));
            new Component('div').controls.add(...rows);
            const el = await settled(mountRows(1, state, (o) => rows[o.id]), 'c0');
            expect(texts(el)).toEqual(['a0', 'c0', 'a1', 'b1', 'c1', 'a2', 'b2', 'c2']);
            expect(codes()).toEqual(['MJX130']);
            expect(rows.map(r => r.isDisposed)).toEqual([false, false, false]);
            expect(live.size).toBe(9);
        });

        test.each([
            ['a child of the row', (...children: Component[]) => children],
            ['a child of a fragment in the row', (...children: Component[]) => [fragment(...children)]],
        ])('a row with an element of its own keeps it and the other children: %s', async (_where, wrap) => {
            const state = reactive({ items: ids(1, 2), bad: ['b1'] });
            const el = await settled(mountRows(0, state, (o) => {
                const li = new Component('li', { 'x-chunk': 1 });
                li.controls.add(...wrap(cell(state, 'a' + o.id, 'b'), cell(state, 'b' + o.id, 'b'), cell(state, 'c' + o.id, 'b')));
                return li;
            }), 'a2b2c2');
            expect(texts(el)).toEqual(['a1c1', 'a2b2c2']);
            expect(codes()).toEqual(['MJX130']);
            state.bad = [];
            state.items.push({ id: 3 });
            await settled({ element: el } as any, 'a3b3c3');
            expect(texts(el)).toEqual(['a1c1', 'a2b2c2', 'a3b3c3']);
        });

        test('a row that is already complete keeps its content when a child added later throws', async () => {
            const state = reactive({ items: ids(1, 2), bad: ['late2'] });
            const rows: Component[] = [];
            const el = await settled(mountRows(1, state, (o) => {
                const row = fragment(cell(state, 'a' + o.id), cell(state, 'b' + o.id));
                rows.push(row);
                return row;
            }), 'b2');
            rows[0].controls.add(cell(state, 'late1'), cell(state, 'late2'), cell(state, 'late3'));
            await settled({ element: el } as any, 'late3');
            expect(texts(el)).toEqual(['a1', 'b1', 'late1', 'late3', 'a2', 'b2']);
            expect(codes()).toEqual(['MJX130']);
            expect(rows[0].isDisposed).toBe(false);
        });

        describe('its other waiting children', () => {
            let reported: any[];
            let onReport: (() => void) | undefined;
            let off: () => void;
            const failures = () => reported.map(e => [e.code, e.cause?.message]);

            beforeEach(() => {
                reported = [];
                onReport = undefined;
                off = errorHandler.addListener((e: any) => { reported.push(e); onReport?.(); });
            });
            afterEach(() => { off(); });

            const rowsWithSlowDispose = (state: State, made: (last: Component) => void = () => { }) => {
                const rows: Component[] = [];
                const render = (o: { id: number }) => {
                    const head = cell(state, 'a' + o.id);
                    if (o.id === 1) head.disposeAsync = () => new Promise<void>(() => { });
                    const last = cell(state, 'c' + o.id);
                    if (o.id === 1) made(last);
                    rows.push(fragment(head, cell(state, 'b' + o.id), last));
                    return rows[rows.length - 1];
                };
                return { rows, render };
            };

            test('one that the application takes out and puts on wait itself is not let in by its old turn', async () => {
                const state = reactive({ items: ids(1, 2), bad: ['b1'] });
                let waiting!: Component;
                const { rows, render } = rowsWithSlowDispose(state, last => { waiting = last; });
                onReport = () => { onReport = undefined; waiting.isWait = true; rows[1].controls.add(waiting); };
                const el = mountRows(1, state, render).element as HTMLElement;
                await until(() => texts(el).includes('c2'));
                await until(() => reported.length === 1);
                expect(tried).not.toContain('c1');
                expect(waiting.isWait).toBe(true);
                expect(texts(el)).toEqual(['a2', 'b2', 'c2']);
                waiting.isWait = false;
                await until(() => texts(el).includes('c1'));
                expect(texts(el)).toEqual(['a2', 'b2', 'c2', 'c1']);
            });

            test('one that the application had put on wait from the start keeps waiting where it is moved', async () => {
                const state = reactive({ items: ids(1, 2), bad: ['b1'] });
                let waiting!: Component;
                const { rows, render } = rowsWithSlowDispose(state, last => { waiting = last; last.isWait = true; });
                onReport = () => { onReport = undefined; rows[1].controls.add(waiting); };
                const el = mountRows(1, state, render).element as HTMLElement;
                await until(() => texts(el).includes('c2') && reported.length === 1);
                expect(waiting.isWait).toBe(true);
                expect(tried).not.toContain('c1');
                expect(texts(el)).toEqual(['a2', 'b2', 'c2']);
            });

            test('a child that failed in another row does not take its first row with it when it returns there', async () => {
                const state = reactive({ items: ids(1, 2), bad: ['c1'] });
                const rows: Component[] = [];
                const el = mountRows(4, state, (o) => {
                    rows.push(o.id === 1
                        ? fragment(cell(state, 'a1'), cell(state, 'b1'), cell(state, 'x1'), cell(state, 'y1'), cell(state, 'c1'))
                        : fragment(cell(state, 'a2'), cell(state, 'b2')));
                    return rows[rows.length - 1];
                }).element as HTMLElement;
                const child = rows[0].controls.items[4];
                rows[1].controls.add(child);
                await until(() => reported.length === 1 && texts(el).includes('b2'));
                expect(texts(el)).toEqual(['a1', 'b1', 'x1', 'y1', 'a2', 'b2']);
                const filler = Array.from({ length: 4 }, (_, i) => cell(state, 'f' + i));
                rows[0].controls.add(...filler, child);
                await until(() => reported.length === 2);
                expect(failures()).toEqual([['MJX130', 'cell c1'], ['MJX130', 'cell c1']]);
                expect(rows[0].isDisposed).toBe(false);
                expect(texts(el)).toEqual(['a1', 'b1', 'x1', 'y1', 'f0', 'f1', 'f2', 'f3', 'a2', 'b2']);
            });

            test('a child the application let in and hid before its turn stays hidden', async () => {
                const state = reactive({ items: ids(1, 2), bad: [] });
                const rows: Component[] = [];
                const el = mountRows(1, state, (o) => {
                    rows.push(fragment(cell(state, 'a' + o.id), cell(state, 'b' + o.id), cell(state, 'c' + o.id)));
                    return rows[rows.length - 1];
                }).element as HTMLElement;
                await Promise.resolve();
                await Promise.resolve();
                const child = rows[0].controls.items[1];
                child.isWait = false;
                expect(texts(el)).toEqual(['a1', 'b1']);
                child.motif.hide();
                await until(() => texts(el).length === 5);
                expect(child.isVisible).toBe(false);
                expect(texts(el)).toEqual(['a1', 'c1', 'a2', 'b2', 'c2']);
            });

            test('a child put on wait after its turn passed keeps waiting when the row fails and it is moved', async () => {
                const state = reactive({ items: ids(1, 2), bad: ['b1'] });
                const rows: Component[] = [];
                let child!: Component;
                onReport = () => { onReport = undefined; rows[1].controls.add(child); };
                const el = mountRows(1, state, (o) => {
                    const head = cell(state, 'a' + o.id);
                    if (o.id === 1) head.disposeAsync = () => new Promise<void>(() => { });
                    const between = cell(state, 'd' + o.id);
                    const view = between.view!;
                    if (o.id === 1) between.view = function (this: any) { child.isWait = true; return view.call(this); } as any;
                    const moved = cell(state, 'c' + o.id);
                    if (o.id === 1) child = moved;
                    rows.push(fragment(head, moved, between, cell(state, 'b' + o.id)));
                    return rows[rows.length - 1];
                }).element as HTMLElement;
                await Promise.resolve();
                await Promise.resolve();
                child.isWait = false;
                await until(() => texts(el).includes('b2') && reported.length === 1);
                expect(tried.indexOf('d1')).toBeGreaterThan(-1);
                expect(child.isWait).toBe(true);
            });

            test('children waiting in an element of the row that the application let in are not built after the row failed', async () => {
                const state = reactive({ items: ids(1, 2), bad: ['b1'] });
                let box!: Component;
                const never = () => new Promise<void>(() => { });
                const el = mountRows(1, state, (o) => {
                    if (o.id !== 1) return fragment(cell(state, 'a2'), cell(state, 'b2'));
                    const head = cell(state, 'a1');
                    box = new Component('div', { 'x-chunk': 1 } as any);
                    box.controls.add(cell(state, 'x1'), cell(state, 'x2'), cell(state, 'x3'));
                    head.disposeAsync = box.disposeAsync = never;
                    return fragment(head, cell(state, 'b1'), box);
                }).element as HTMLElement;
                await Promise.resolve();
                await Promise.resolve();
                box.isWait = false;
                expect(tried).toEqual(['a1', 'x1']);
                await until(() => texts(el).includes('b2') && reported.length === 1);
                await settled(mountRows(1, reactive({ items: ids(8, 9), bad: [] }), (o) => cell(state, 'p' + o.id)), 'p9');
                expect(tried.filter(t => t.startsWith('x'))).toEqual(['x1', 'x2']);
            });

            test('the error of the row is reported, not the one its disposal throws', async () => {
                const state = reactive({ items: ids(1, 2), bad: ['b1'] });
                const el = mountRows(1, state, (o) => {
                    const row = fragment(cell(state, 'a' + o.id), cell(state, 'b' + o.id));
                    const dispose = row.dispose;
                    row.dispose = function (this: Component, ...args: any[]) { const done = (dispose as any).apply(this, args); if (o.id === 1) throw new Error('dispose'); return done; } as any;
                    return row;
                }).element as HTMLElement;
                await until(() => texts(el).includes('b2') && reported.length > 0);
                expect(failures()).toEqual([['MJX130', 'cell b1']]);
                expect(texts(el)).toEqual(['a2', 'b2']);
            });

            test('a row that failed and is then taken out of the list leaves nothing behind', async () => {
                const state = reactive({ items: ids(1, 2, 3), bad: ['b2'] });
                const ul = mountRows(1, state, (o) => fragment(cell(state, 'a' + o.id), cell(state, 'b' + o.id)));
                const el = ul.element as HTMLElement;
                await until(() => texts(el).includes('b3') && reported.length === 1);
                state.items.splice(1, 1);
                await until(() => texts(el).length === 4);
                const plain = reactive({ items: ids(1, 3), bad: [] });
                const other = mountRows(0, plain, (o) => fragment(cell(plain, 'a' + o.id), cell(plain, 'b' + o.id)));
                expect(el.innerHTML).toBe((other.element as HTMLElement).innerHTML);
                expect(tried.filter(t => t === 'b2')).toEqual(['b2']);
                expect(reported).toHaveLength(1);
            });
        });
    });

    describe('a child that waits for its turn when the application writes isWait', () => {
        const cell = (text: string) => {
            const c = new Component('li');
            c.view = (): any => { (c.element as HTMLElement).textContent = text; return null; };
            return c;
        };
        const fragment = (...children: Component[]) => {
            const row = (motifFragment as any)({}) as Component;
            row.controls.add(...children);
            return row;
        };
        const mountRows = (parts: (id: number) => Component[]) => {
            const rows: Component[] = [];
            const ul = new Component('ul', { 'x-chunk': 1 });
            ul.bindings.list(() => [{ id: 1 }, { id: 2 }], (o: { id: number }) => {
                rows.push(fragment(...parts(o.id)));
                return rows[rows.length - 1];
            });
            app.run(host, ul);
            return { rows, el: ul.element as HTMLUListElement };
        };
        const letters = (id: number) => ['a', 'b', 'c'].map(name => cell(name + id));
        const traces = (el: Element) => [...el.childNodes].filter(n => n.nodeType === Node.COMMENT_NODE && n.textContent === 'h').length;
        const turns = async (later: boolean) => { if (later) { await Promise.resolve(); await Promise.resolve(); } };
        const when = [['the turn that made it', false], ['a later turn', true]] as const;
        const all = ['a1', 'b1', 'c1', 'a2', 'b2', 'c2'];
        const held = all.filter(text => text !== 'b1');

        test.each(when)('false in %s builds it at once', async (_when, later) => {
            const { rows, el } = mountRows(letters);
            await turns(later);
            const child = rows[0].controls.items[1];
            child.isWait = false;
            expect(texts(el)).toEqual(['a1', 'b1']);
            expect(child.isWait).toBe(false);
            await until(() => texts(el).length === 6);
            expect(texts(el)).toEqual(all);
        });

        test.each(when)('true in %s keeps it waiting after its turn', async (_when, later) => {
            const { rows, el } = mountRows(letters);
            await turns(later);
            const child = rows[0].controls.items[1];
            child.isWait = true;
            await until(() => texts(el).length >= held.length);
            await tick(40);
            expect(child.isWait).toBe(true);
            expect(texts(el)).toEqual(held);
            child.isWait = false;
            expect(texts(el)).toEqual(all);
        });

        test.each(when)('false and then true in %s keeps it waiting after its turn', async (_when, later) => {
            const { rows, el } = mountRows(letters);
            await turns(later);
            const child = rows[0].controls.items[1];
            child.isWait = false;
            child.isWait = true;
            await until(() => texts(el).length >= held.length);
            await tick(40);
            expect(child.isWait).toBe(true);
            expect(texts(el)).toEqual(held);
        });

        test.each(when)('true and then false in %s builds it', async (_when, later) => {
            const { rows, el } = mountRows(letters);
            await turns(later);
            const child = rows[0].controls.items[1];
            child.isWait = true;
            child.isWait = false;
            await until(() => texts(el).length === 6);
            expect(child.isWait).toBe(false);
            expect(texts(el)).toEqual(all);
        });

        const release = (child: Component) => {
            const sibling = fragment();
            sibling.onBuilt = () => { child.isWait = false; };
            return sibling;
        };

        test('false from a sibling while the container is being built: it is built and shown', async () => {
            const ul = new Component('ul', { 'x-chunk': 1 });
            const [a, b, c] = letters(1);
            ul.controls.add(a, b, release(b), c);
            app.run(host, ul);
            const el = ul.element as HTMLElement;
            await until(() => texts(el).length === 3);
            expect(texts(el)).toEqual(['a1', 'b1', 'c1']);
            expect(traces(el)).toBe(0);
        });

        test('false from a sibling while the row is being built: it is built and shown', async () => {
            const { el } = mountRows(id => { const [a, b, c] = letters(id); return [a, b, release(b), c]; });
            await until(() => texts(el).length === 6);
            expect(texts(el)).toEqual(all);
            expect(traces(el)).toBe(0);
        });
    });

    test('disposing the list while rows are pending renders nothing more', async () => {
        const state = reactive({ items: notes(6) });
        const list = mountList(2, state);
        await list.component.dispose();
        await tick(60);
        expect(list.renders()).toBe(2);
    });
});

describe('a list whose rows the application keeps and returns again', () => {
    type Item = { id: number };
    const ids = (...list: number[]): Item[] => list.map(id => ({ id }));
    let errors: string[];
    let spy: jest.SpyInstance;
    beforeEach(() => {
        errors = [];
        spy = jest.spyOn(console, 'error').mockImplementation((...args: any[]) => { errors.push(args.map(String).join(' ')); });
    });
    afterEach(() => { spy.mockRestore(); });

    const cell = (text: string, broken: () => boolean, tag: string) => {
        const c = new Component(tag);
        c.view = (): any => {
            if (broken()) throw new Error('cell ' + text);
            (c.element as HTMLElement).textContent = text;
            return null;
        };
        return c;
    };
    const shapes = {
        'rows of one element': (cells: (tag: string) => Component[]) => {
            const row = new Component('li');
            row.controls.add(...cells('b'));
            return row;
        },
        'fragment rows': (cells: (tag: string) => Component[]) => {
            const row = (motifFragment as any)({}) as Component;
            row.controls.add(...cells('li'));
            return row;
        },
    };
    const mountKept = (chunk: number, shape: keyof typeof shapes, items: Item[], bad = 0) => {
        const state = reactive({ items });
        const kept = new Map<number, Component>();
        const failing = { id: bad };
        const ul = new Component('ul', { 'x-chunk': chunk });
        ul.bindings.list(() => state.items, (o: Item) => {
            const id = o.id;
            if (!kept.has(id)) kept.set(id, shapes[shape](tag => [cell('a' + id, () => false, tag), cell('b' + id, () => failing.id === id, tag)]));
            return kept.get(id)!;
        });
        app.run(host, ul);
        const el = ul.element as HTMLElement;
        const shows = async (...list: number[]) => {
            const text = list.map(id => `a${id}b${id}`).join('');
            await until(() => el.textContent === text, 1000).catch(() => { });
            expect(el.textContent).toBe(text);
        };
        return { state, kept, failing, shows };
    };
    const changes: [string, (items: Item[]) => Item[], number[]][] = [
        ['reversed', items => [...items].reverse(), [4, 3, 1]],
        ['given a row in front', items => [{ id: 9 }, ...items], [9, 1, 3, 4]],
        ['given a row at the end', items => [...items, { id: 9 }], [1, 3, 4, 9]],
        ['reversed and given a row in front', items => [{ id: 9 }, ...[...items].reverse()], [9, 4, 3, 1]],
        ['reversed and given a row at the end', items => [...[...items].reverse(), { id: 9 }], [4, 3, 1, 9]],
    ];
    const kinds = [0, 1, 4].flatMap(chunk => (Object.keys(shapes) as (keyof typeof shapes)[]).flatMap(shape => changes.map(([how, change, order]) => [chunk, shape, how, change, order] as const)));

    test.each(kinds)('x-chunk %i, %s: a row that failed is returned again and the list is %s', async (chunk, shape, _how, change, order) => {
        const { state, kept, failing, shows } = mountKept(chunk, shape, ids(1, 2, 3, 4), 2);
        await until(() => errors.length > 0 && kept.size === 4);
        await shows(1, 3, 4);
        await until(() => kept.get(2)!.isDisposed);
        failing.id = 0;
        state.items = [...state.items];
        await shows(1, 3, 4);
        state.items = change(state.items);
        await shows(...order);
        state.items = [...state.items].reverse();
        await shows(...[...order].reverse());
        expect(errors).toHaveLength(1);
    });

    test.each(kinds)('x-chunk %i, %s: a row the application disposed is returned again and the list is %s', async (chunk, shape, _how, change, order) => {
        const { state, kept, shows } = mountKept(chunk, shape, ids(1, 2, 3, 4));
        await shows(1, 2, 3, 4);
        await kept.get(2)!.dispose();
        await shows(1, 3, 4);
        state.items = change(state.items);
        await shows(...order);
        state.items = [...state.items].reverse();
        await shows(...[...order].reverse());
        expect(errors).toEqual([]);
    });
});
