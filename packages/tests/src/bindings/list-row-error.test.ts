import { Component, effect, errorHandler, motifFragment, reactive } from '@motifx/core';

const tick = (ms = 5) => new Promise(r => setTimeout(r, ms));
const waitFor = async (cond: () => boolean, timeout = 2000) => {
    const start = Date.now();
    while (!cond()) {
        if (Date.now() - start > timeout) throw new Error('waitFor timeout');
        await tick();
    }
};

type Order = { id: number; customer: { name: string } | null };

const order = (id: number, name: string | null = 'c' + id): Order => ({ id, customer: name === null ? null : { name } });

const line = (text: string) => {
    const li = new Component('li');
    (li.element as HTMLElement).textContent = text;
    return li;
};

class Card extends Component {
    static made = 0;
    constructor(private order: Order) {
        super('li');
        Card.made++;
    }
    view(): any {
        const name = this.order.customer!.name;
        (this.element as HTMLElement).textContent = name;
        return null;
    }
}

describe('a list row that throws', () => {
    let host: HTMLElement;
    let root: Component;
    let reported: any[];
    let off: () => void;
    let spy: jest.SpyInstance;

    const mount = async (state: any, row: (item: any, index: number) => any, props: any = {}) => {
        const ul = new Component('ul', props);
        ul.bindings.list(() => state.items, row);
        root.controls.add(ul);
        await tick();
        return ul;
    };
    const texts = () => Array.from(host.querySelectorAll('li')).map(li => li.textContent);
    const messages = () => reported.map(e => [e.code, e.message, e.cause?.message]);

    beforeEach(() => {
        spy = jest.spyOn(console, 'error').mockImplementation(() => { });
        reported = [];
        off = errorHandler.addListener((e: any) => { reported.push(e); });
        host = document.body.appendChild(document.createElement('div'));
        root = new Component(host);
        root.build();
        Card.made = 0;
    });

    afterEach(async () => {
        off();
        spy.mockRestore();
        await root.dispose();
        host.remove();
    });

    test('the other rows are shown on the first render', async () => {
        const state = reactive({ items: [order(1), order(2, null), order(3)] });
        await mount(state, (o: Order) => line(o.customer!.name));
        expect(texts()).toEqual(['c1', 'c3']);
        expect(reported.map(e => e.code)).toEqual(['MJX213']);
        expect(reported[0].message).toContain('index 1');
        expect(reported[0].cause).toBeInstanceOf(TypeError);
    });

    test('the other rows are shown when a new array replaces the old one', async () => {
        const state = reactive({ items: [order(1), order(2), order(3)] });
        await mount(state, (o: Order) => line(o.customer!.name));
        state.items = [order(4), order(5, null), order(6)];
        await tick();
        expect(texts()).toEqual(['c4', 'c6']);
    });

    test('rows added after a bad one are shown and built rows are kept', async () => {
        const state = reactive({ items: [order(1), order(2)] });
        await mount(state, (o: Order) => line(o.customer!.name));
        const [first, second] = Array.from(host.querySelectorAll('li'));
        state.items.push(order(3, null));
        await tick();
        state.items.push(order(4));
        await tick();
        expect(texts()).toEqual(['c1', 'c2', 'c4']);
        expect(Array.from(host.querySelectorAll('li')).slice(0, 2)).toEqual([first, second]);
    });

    test('a repaired row takes its own place on the next update of the list', async () => {
        const state = reactive({ items: [order(1), order(2, null), order(3)] });
        await mount(state, (o: Order) => line(o.customer!.name));
        state.items[1].customer = { name: 'fixed' };
        state.items.push(order(4));
        await tick();
        expect(texts()).toEqual(['c1', 'fixed', 'c3', 'c4']);
        expect(reported.length).toBe(1);
        const comments = (el: Element) => Array.from(el.childNodes).filter(n => n.nodeType === Node.COMMENT_NODE).length;
        const plain = new Component('ul');
        plain.bindings.list(() => [1], () => line('x'));
        root.controls.add(plain);
        await tick();
        expect(comments(host.querySelector('ul')!)).toBe(comments(plain.element as Element));
    });

    test('sorting and removing keep the order while a bad row is in the list', async () => {
        const state = reactive({ items: [order(1), order(2, null), order(3), order(4)] });
        await mount(state, (o: Order) => line(o.customer!.name));
        state.items.reverse();
        await tick();
        expect(texts()).toEqual(['c4', 'c3', 'c1']);
        state.items = state.items.filter(o => o.customer);
        await tick();
        expect(texts()).toEqual(['c4', 'c3', 'c1']);
        const before = reported.length;
        state.items.push(order(5));
        await tick();
        expect(texts()).toEqual(['c4', 'c3', 'c1', 'c5']);
        expect(reported.length).toBe(before);
    });

    test('several bad rows are reported once per update with their number', async () => {
        const state = reactive({ items: [order(1, null), order(2), order(3, null), order(4, null)] });
        await mount(state, (o: Order) => line(o.customer!.name));
        expect(texts()).toEqual(['c2']);
        expect(reported.length).toBe(1);
        expect(reported[0].message).toContain('index 0');
        expect(reported[0].message).toContain('2 more');
    });

    test('primitive rows follow the same rule', async () => {
        const state = reactive({ items: ['a', 'b', 'c'], bad: 'b' });
        await mount(state, (s: string) => { if (s === state.bad) throw new Error('row ' + s); return line(s); });
        expect(texts()).toEqual(['a', 'c']);
        state.bad = '';
        state.items.push('d');
        await tick();
        expect(texts()).toEqual(['a', 'b', 'c', 'd']);
    });

    test('a row function that returns no component is reported with MJX201 as the cause', async () => {
        const state = reactive({ items: [1, 2, 3] });
        await mount(state, (n: number) => n === 2 ? null : line(String(n)));
        expect(texts()).toEqual(['1', '3']);
        expect(reported.map(e => [e.code, e.cause?.code])).toEqual([['MJX213', 'MJX201']]);
    });

    test('a row whose view throws on an update is reported and tried again', async () => {
        const state = reactive({ items: [order(1)] });
        await mount(state, (o: Order) => new Card(o));
        state.items.push(order(2, null), order(3));
        await tick();
        expect(texts().filter(Boolean)).toEqual(['c1', 'c3']);
        expect(messages()).toEqual([['MJX213', expect.stringContaining('index 1'), expect.stringContaining('null')]]);
        state.items[1].customer = { name: 'fixed' };
        state.items.push(order(4));
        await tick();
        expect(texts()).toEqual(['c1', 'fixed', 'c3', 'c4']);
        expect(Card.made).toBe(5);
    });

    const firstRender = async (state: any, row: (item: any) => any) => {
        const section = new Component('section');
        const ul = new Component('ul');
        ul.bindings.list(() => state.items, row);
        section.controls.add(ul, line('footer'));
        root.controls.add(section);
        await tick();
        return section;
    };

    const wrapped = (o: Order, props: any = {}) => {
        const li = new Component('li', props);
        const inner = new Component('b');
        inner.view = (): any => { (inner.element as HTMLElement).textContent = o.customer!.name; return null; };
        li.controls.add(inner);
        return li;
    };

    test.each([
        ['a class', (o: Order) => new Card(o)],
        ['an element with a throwing component inside', (o: Order) => wrapped(o)],
    ])('a row that is %s does not take the page down on the first render', async (_name, row) => {
        const state = reactive({ items: [order(1), order(2, null), order(3)] });
        await firstRender(state, row);
        expect(texts()).toEqual(['c1', 'c3', 'footer']);
        expect(messages()).toEqual([['MJX213', expect.stringContaining('index 1'), expect.stringContaining('null')]]);
        state.items[1].customer = { name: 'fixed' };
        state.items.push(order(4));
        await tick();
        expect(texts()).toEqual(['c1', 'fixed', 'c3', 'c4', 'footer']);
        expect(reported.length).toBe(1);
    });

    test('rows that fail in the row function and while they are built share one report', async () => {
        const state = reactive({ items: [order(1), order(2, null), order(3, null), order(4), order(5, null)] });
        await firstRender(state, (o: Order) => { if (o.id === 3) throw new Error('row function'); return new Card(o); });
        expect(texts()).toEqual(['c1', 'c4', 'footer']);
        expect(reported.length).toBe(1);
        expect(reported[0].message).toContain('index 1');
        expect(reported[0].message).toContain('2 more');
    });

    test('every row can fail on the first render', async () => {
        const state = reactive({ items: [order(1, null), order(2, null)] });
        await firstRender(state, (o: Order) => new Card(o));
        expect(texts()).toEqual(['footer']);
        state.items = [order(3)];
        await tick();
        expect(texts()).toEqual(['c3', 'footer']);
    });

    test('random changes keep the order while some rows throw in view', async () => {
        for (let seed = 1; seed <= 40; seed++) {
            let state = seed * 7919;
            const random = (n: number) => { state = (state * 1664525 + 1013904223) >>> 0; return Math.floor(state / 4294967296 * n); };
            let next = 0;
            const make = () => order(++next, random(3) === 0 ? null : 'c' + next);
            const model = reactive({ items: [make(), make(), make(), make()] });
            const section = await firstRender(model, (o: Order) => new Card(o));
            for (let step = 0; step < 8; step++) {
                const items = model.items;
                const at = random(items.length + 1);
                [
                    () => { items.splice(at, 0, make()); },
                    () => { items.splice(at, 1); },
                    () => { items.reverse(); },
                    () => { items.push(make()); },
                    () => { if (items.length) items.push(items.shift()!); },
                    () => { if (items[at]) items[at].customer = items[at].customer ? null : { name: 'c' + items[at].id }; items.push(make()); },
                    () => { model.items = [make(), ...items.slice(0, 2), make()]; },
                ][random(7)]();
                await tick(0);
                const right = model.items.map(o => 'c' + o.id);
                const rows = texts().slice(0, -1);
                expect(rows).toEqual(right.filter(name => rows.includes(name)));
                expect(model.items.filter(o => o.customer).every(o => rows.includes('c' + o.id))).toBe(true);
            }
            await section.dispose();
        }
    });

    test.each(['first render', 'update'])('a row that failed on the %s is released at once', async (when) => {
        const state = reactive({ items: when === 'update' ? [] as Order[] : [order(1), order(2, null)], title: 'a' });
        const reads: string[] = [];
        await firstRender(state, (o: Order) => wrapped(o, { title: () => { reads.push(o.id + state.title); return state.title; } }));
        if (when === 'update') state.items.push(order(1), order(2, null));
        await tick();
        reads.length = 0;
        state.title = 'b';
        await tick();
        expect(reads).toEqual(['1b']);
        expect(texts()).toEqual(['c1', 'footer']);
    });

    test('an error listener that reads reactive data does not subscribe the list', async () => {
        const state = reactive({ items: [order(1), order(2, null)], other: 0 });
        let runs = 0;
        const stop = errorHandler.addListener(() => { void state.other; });
        const ul = new Component('ul');
        ul.bindings.list(() => { runs++; return state.items; }, (o: Order) => line(o.customer!.name));
        root.controls.add(ul);
        await tick();
        state.other++;
        await tick();
        stop();
        expect(runs).toBe(1);
    });

    test('an error listener that reads reactive data does not subscribe the list when a row fails on an update', async () => {
        const state = reactive({ items: [order(1)], other: 0 });
        let runs = 0;
        let seen = 0;
        const stopListening = errorHandler.addListener(() => { void state.other; });
        const ul = new Component('ul');
        ul.bindings.list(() => { runs++; return state.items; }, (o: Order) => new Card(o));
        root.controls.add(ul);
        state.items.push(order(2, null));
        await waitFor(() => reported.length === 1);
        const before = runs;
        const stop = effect(() => { seen = state.other; });
        state.other = 1;
        await waitFor(() => seen === 1);
        stop();
        stopListening();
        expect(runs).toBe(before);
    });

    test('rows of a chunked list that throw in view are skipped in the first slice and in the later ones', async () => {
        const state = reactive({ items: [1, 2, 3, 4, 5, 6].map(id => order(id, id === 2 || id === 5 ? null : 'c' + id)) });
        await mount(state, (o: Order) => new Card(o), { 'x-chunk': 2 });
        await waitFor(() => texts().includes('c6'));
        expect(texts()).toEqual(['c1', 'c3', 'c4', 'c6']);
        expect(reported.map(e => e.code)).toEqual(['MJX213', 'MJX130']);
    });

    test('a bad row of a list inside a list does not take the outer row with it', async () => {
        const state = reactive({ items: [{ orders: [order(1), order(2, null)] }, { orders: [order(3, null), order(4)] }] });
        await firstRender(state, (group: any) => {
            const ul = new Component('ul');
            ul.bindings.list(() => group.orders, (o: Order) => new Card(o));
            return ul;
        });
        expect(texts()).toEqual(['c1', 'c4', 'footer']);
        expect(host.querySelectorAll('ul ul').length).toBe(2);
        expect(reported.map(e => e.code)).toEqual(['MJX213', 'MJX213']);
    });

    test('a list that is still waiting reports its bad rows when it is built', async () => {
        const state = reactive({ items: [order(1), order(2, null)], wait: true });
        root.controls.add(line('footer'));
        await mount(state, (o: Order) => new Card(o), { 'x-wait': () => state.wait });
        state.items.push(order(3));
        await tick();
        expect(texts()).toEqual(['footer']);
        expect(reported).toEqual([]);
        state.wait = false;
        await waitFor(() => texts().length > 1);
        expect(texts()).toEqual(['footer', 'c1', 'c3']);
        expect(reported.map(e => e.code)).toEqual(['MJX213']);
    });

    test('a fragment row that throws leaves none of its elements', async () => {
        const state = reactive({ items: [order(1), order(2, null), order(3)] });
        await firstRender(state, (o: Order) => {
            const row = (motifFragment as any)({});
            row.controls.add(line('head' + o.id), new Card(o));
            return row;
        });
        expect(texts()).toEqual(['head1', 'c1', 'head3', 'c3', 'footer']);
        expect(reported.map(e => e.code)).toEqual(['MJX213']);
    });

    test('only the row that threw is disposed', async () => {
        const state = reactive({ items: [order(1), order(2, null), order(3)] });
        const gone: number[] = [];
        await firstRender(state, (o: Order) => {
            const row = new Card(o);
            row.motif.setDisposable(() => { gone.push(o.id); });
            return row;
        });
        await waitFor(() => gone.length > 0);
        expect(gone).toEqual([2]);
    });

    describe('a row the application made and gave to the list', () => {
        const owned = (orders: Order[], row: (o: Order) => Component) => {
            const rows = orders.map(row);
            new Component('div').controls.add(...rows);
            return { rows, items: orders.map((o, i) => ({ order: o, row: rows[i] })) };
        };

        test.each([
            ['first render', 'its own view', (o: Order) => new Card(o)],
            ['first render', 'a component inside it', (o: Order) => wrapped(o)],
            ['update', 'its own view', (o: Order) => new Card(o)],
            ['update', 'a component inside it', (o: Order) => wrapped(o)],
        ])('is not disposed when it throws on the %s in %s', async (when, _where, row) => {
            const orders = [order(1), order(2, null), order(3)];
            const { rows, items } = owned(orders, row);
            const state = reactive({ items: when === 'update' ? [] as any[] : items });
            await firstRender(state, (item: any) => item.row);
            if (when === 'update') state.items.push(...items);
            await waitFor(() => reported.length > 0);
            expect(texts()).toEqual(['c1', 'c3', 'footer']);
            expect(reported.map(e => e.code)).toEqual(['MJX213']);
            expect(rows.map(r => r.isDisposed)).toEqual([false, false, false]);
            orders[1].customer = { name: 'fixed' };
            const more = owned([order(4)], row);
            state.items.push(more.items[0]);
            await waitFor(() => texts().includes('c4'));
            expect(texts()).toEqual(['c1', 'c3', 'c4', 'footer']);
            state.items.reverse();
            await waitFor(() => texts()[0] === 'c4');
            expect(texts()).toEqual(['c4', 'c3', 'c1', 'footer']);
            expect(rows.map(r => r.isDisposed)).toEqual([false, false, false]);
            expect(reported.length).toBe(1);
        });
    });

    test('a bad row inside the first slice of a chunked list does not hide the others', async () => {
        const state = reactive({ items: [order(1), order(2, null), order(3), order(4)] });
        await mount(state, (o: Order) => line(o.customer!.name), { 'x-chunk': 2 });
        for (let i = 0; i < 100 && texts().length < 3; i++) await tick(10);
        expect(texts()).toEqual(['c1', 'c3', 'c4']);
    });

    test('disposing the list with a bad row leaves nothing behind', async () => {
        const state = reactive({ items: [order(1), order(2, null)] });
        const ul = await mount(state, (o: Order) => line(o.customer!.name));
        await ul.dispose();
        const before = reported.length;
        state.items.push(order(3));
        await tick();
        expect(reported.length).toBe(before);
        expect(host.querySelector('ul')).toBeNull();
    });
});
