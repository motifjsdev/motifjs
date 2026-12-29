import { Component, errorHandler, reactive } from '@motifx/core';

const tick = (ms = 5) => new Promise(r => setTimeout(r, ms));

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
