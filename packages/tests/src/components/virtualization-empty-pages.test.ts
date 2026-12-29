import { Application, Component, Virtualization } from '@motifx/core';

const H = 20;
const settle = async (turns = 1) => { for (let i = 0; i < turns; i++) await new Promise(r => setTimeout(r, 0)); };

interface Row { id: number }
type Page = { items: Row[]; hasMore: boolean };

const rows = (from: number, n: number): Row[] => Array.from({ length: n }, (_, i) => ({ id: from + i }));

describe('Virtualization when pages come back empty', () => {
    let app: Application;
    let root: Component;
    let warn: jest.SpyInstance;
    let requested: number[];

    const setup = async (pageOf: (page: number) => Page, props: any = {}) => {
        const virt = new Virtualization<Row>({
            itemHeight: H,
            pageSize: 2,
            dataRequest: async ({ page }) => {
                requested.push(page);
                if (requested.length > 500) return { items: [], totalCount: 0, hasMore: false };
                return { ...pageOf(page), totalCount: 1000 };
            },
            itemTemplate: row => new Component('div', { initializeComponent: (s: any) => { s.class.add('row'); s.element.dataset.id = String(row.id); } }),
            ...props,
        });
        const el = virt.element as HTMLElement;
        let top = 0;
        Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 100 });
        Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = v; } });
        root = new Component(document.body.appendChild(document.createElement('div')));
        root.build();
        root.controls.add(virt);
        await settle(80);
        return {
            virt, el,
            ids: () => Array.from(el.querySelectorAll<HTMLElement>('.row')).map(r => Number(r.dataset.id)),
            async scroll() { el.dispatchEvent(new Event('scroll')); await settle(80); },
        };
    };
    const warnings = () => warn.mock.calls.filter(c => String(c[0]).includes('MJX214'));

    beforeEach(() => {
        warn = jest.spyOn(console, 'warn').mockImplementation(() => { });
        app = Application.CreateBuilder().build();
        app.useDevelopment(true);
        requested = [];
    });

    afterEach(async () => {
        await root.dispose();
        await app.dispose();
        warn.mockRestore();
        document.body.innerHTML = '';
    });

    const endless = (page: number): Page => ({ items: page === 0 ? rows(0, 2) : [], hasMore: true });

    test('the list stops asking after 30 empty pages in a row and warns once', async () => {
        const h = await setup(endless);
        expect(requested.length).toBe(31);
        expect(h.ids()).toEqual([0, 1]);
        expect(warnings().length).toBe(1);
        expect(String(warnings()[0][0])).toContain('hasMore');
    });

    test('a scroll asks for one more page and goes on when it has rows', async () => {
        let ready = false;
        const h = await setup(page => ready ? { items: rows(page * 2, 2), hasMore: page < 40 } : endless(page));
        await h.scroll();
        expect(requested.length).toBe(32);
        expect(warnings().length).toBe(1);
        ready = true;
        await h.scroll();
        expect(h.ids().length).toBeGreaterThan(4);
    });

    test('empty pages between full ones are passed', async () => {
        const h = await setup(page => ({ items: page % 20 === 0 ? rows(page, 2) : [], hasMore: page < 100 }));
        expect(h.ids()).toEqual([0, 1, 20, 21, 40, 41, 60, 61, 80, 81]);
        expect(warnings().length).toBe(0);
    });

    test('a list that ends with empty pages asks up to the last one', async () => {
        const h = await setup(page => ({ items: page === 0 ? rows(0, 2) : [], hasMore: page < 12 }));
        expect(requested.length).toBe(13);
        expect(h.virt.getState().hasMore).toBe(false);
        expect(warnings().length).toBe(0);
    });

    test('refresh starts the count again', async () => {
        const h = await setup(endless);
        requested = [];
        await h.virt.refresh();
        await settle(80);
        expect(requested.length).toBe(31);
        expect(warnings().length).toBe(2);
    });
});
