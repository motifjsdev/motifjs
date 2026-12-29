import { Component, ComponentBase, Virtualization, errorHandler } from '@motifx/core';

const H = 20;
const settle = () => new Promise(r => setTimeout(r, 0)).then(() => new Promise(r => setTimeout(r, 0)));

interface Row { id: number; name: string | null; h?: number }

const makeRows = (n: number, ...bad: number[]): Row[] => Array.from({ length: n }, (_, id) => ({ id, name: bad.includes(id) ? null : 'n' + id }));

const template = (row: Row) => {
    const text = row.name!.toUpperCase();
    return new Component('div', {
        initializeComponent: (s: ComponentBase) => {
            s.class.add('row');
            (s.element as HTMLElement).dataset.id = String(row.id);
            (s.element as HTMLElement).textContent = text;
        },
    });
};

class Card extends Component {
    static disposed = 0;
    constructor(private row: Row) { super('div'); }
    view(): any {
        this.class.add('row');
        (this.element as HTMLElement).dataset.id = String(this.row.id);
        (this.element as HTMLElement).textContent = this.row.name!.toUpperCase();
        return null;
    }
    onDisposing() { Card.disposed++; }
}

describe('a Virtualization row that throws', () => {
    let reported: any[];
    let off: () => void;
    let spy: jest.SpyInstance;
    let root: Component;

    const setup = async (data: Row[], props: any = {}) => {
        const virt = new Virtualization<Row>({
            itemHeight: H,
            dataRequest: async () => ({ items: data, totalCount: data.length, hasMore: false }),
            itemTemplate: template,
            ...props,
        });
        const el = virt.element as HTMLElement;
        let top = 0;
        Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 100 });
        Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = v; } });
        root = new Component(document.body.appendChild(document.createElement('div')));
        root.build();
        root.controls.add(virt);
        await settle();
        const heights = () => Array.from(el.children).map(c => (c as HTMLElement).classList.contains('row') ? H : parseFloat((c as HTMLElement).style.height));
        return {
            virt, el, heights,
            ids: () => Array.from(el.querySelectorAll<HTMLElement>('.row')).map(r => Number(r.dataset.id)),
            total: () => heights().reduce((a, b) => a + b, 0),
            async scrollTo(px: number) { el.scrollTop = px; el.dispatchEvent(new Event('scroll')); await settle(); },
        };
    };
    const codes = () => reported.map(e => e.code);

    beforeEach(() => {
        spy = jest.spyOn(console, 'error').mockImplementation(() => { });
        reported = [];
        off = errorHandler.addListener((e: any) => { reported.push(e); });
        Card.disposed = 0;
    });

    afterEach(async () => {
        await root.dispose();
        off();
        spy.mockRestore();
        document.body.innerHTML = '';
    });

    test('the other rows are shown on the first load and the error names the row', async () => {
        const h = await setup(makeRows(4, 1));
        expect(h.ids()).toEqual([0, 2, 3]);
        expect(codes()).toEqual(['MJX213']);
        expect(reported[0].message).toContain('index 1');
        expect(reported[0].cause).toBeInstanceOf(TypeError);
        expect(h.virt.getState().error).toBeUndefined();
    });

    test('the row keeps its space so the rows below stay where the scroll expects them', async () => {
        const h = await setup(makeRows(100, 1));
        expect(h.heights().slice(0, 4)).toEqual([0, H, H, H]);
        expect(h.total()).toBe(100 * H);
        await h.scrollTo(50 * H);
        expect(h.total()).toBe(100 * H);
    });

    test('an errorTemplate is not shown for a row', async () => {
        const h = await setup(makeRows(3, 1), { errorTemplate: () => { const c = new Component('p'); c.class.add('failed'); return c; } });
        expect(h.el.querySelector('.failed')).toBeNull();
        expect(h.ids()).toEqual([0, 2]);
    });

    test('a row whose view throws leaves no half-built element and is disposed', async () => {
        const h = await setup(makeRows(4, 1), { itemTemplate: (r: Row) => new Card(r) });
        expect(h.ids()).toEqual([0, 2, 3]);
        expect(codes()).toEqual(['MJX213']);
        expect(h.total()).toBe(4 * H);
        expect(Card.disposed).toBe(1);
    });

    test.each([['itemTemplate', template], ['view', (r: Row) => new Card(r)]])('scrolling to a bad row draws the rows around it and reports it once (%s)', async (_, itemTemplate) => {
        const h = await setup(makeRows(100, 50), { itemTemplate });
        expect(codes()).toEqual([]);
        await h.scrollTo(48 * H);
        expect(h.ids()).toContain(49);
        expect(h.ids()).toContain(51);
        expect(h.ids()).not.toContain(50);
        await h.scrollTo(47 * H);
        await h.scrollTo(48 * H);
        expect(codes()).toEqual(['MJX213']);
        expect(reported[0].message).toContain('index 50');
        expect(h.total()).toBe(100 * H);
    });

    test('a repaired row is built on the next change of the data and the others are kept', async () => {
        const data = makeRows(4, 1);
        const h = await setup(data);
        const first = h.el.querySelector('.row');
        data[1].name = 'fixed';
        h.virt.setData(data);
        expect(h.ids()).toEqual([0, 1, 2, 3]);
        expect(h.el.querySelector('.row')).toBe(first);
        expect(codes()).toEqual(['MJX213']);
        expect(h.el.children.length).toBe(6);
    });

    test('a bad row in the next page does not mark the page request as failed', async () => {
        const all = makeRows(40, 12);
        const h = await setup([], {
            pageSize: 10,
            dataRequest: async ({ page, pageSize }: any) => ({ items: all.slice(page * pageSize, (page + 1) * pageSize), totalCount: 40, hasMore: (page + 1) * pageSize < 40 }),
        });
        await h.scrollTo(8 * H);
        await settle();
        expect(h.ids()).toContain(11);
        expect(h.ids()).toContain(13);
        expect(h.virt.getState().error).toBeUndefined();
        expect(new Set(codes())).toEqual(new Set(['MJX213']));
    });

    test('several bad rows are reported once with their number', async () => {
        const h = await setup(makeRows(5, 0, 2, 3));
        expect(h.ids()).toEqual([1, 4]);
        expect(reported.length).toBe(1);
        expect(reported[0].message).toContain('index 0');
        expect(reported[0].message).toContain('2 more');
    });

    test('with item heights the space of a bad row follows updateHeights', async () => {
        const data = makeRows(4, 1).map(r => ({ ...r, h: r.id === 1 ? 50 : H }));
        const h = await setup(data, { itemHeight: (r: Row) => r.h! });
        expect(h.heights()).toEqual([0, H, 50, H, H, 0]);
        data[1].h = 30;
        h.virt.updateHeights();
        expect(h.heights()).toEqual([0, H, 30, H, H, 0]);
    });

    test('a bad row at the top of the screen keeps the scroll position when items are added above', async () => {
        const data = makeRows(500, 100);
        const h = await setup(data);
        await h.scrollTo(100 * H + 7);
        h.virt.setData([{ id: -1, name: 'new' }, ...data]);
        expect(h.el.scrollTop).toBe(101 * H + 7);
    });

    test('a failed request still shows the error view', async () => {
        const h = await setup([], { dataRequest: async () => { throw new Error('offline'); }, errorTemplate: (e: Error) => { const c = new Component('p'); (c.element as HTMLElement).textContent = e.message; return c; } });
        expect(h.el.querySelector('p')?.textContent).toBe('offline');
        expect(codes()).toEqual([]);
    });
});
