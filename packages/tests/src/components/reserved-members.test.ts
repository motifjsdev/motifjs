/**
 * @jest-environment jsdom
 */
import { Component, Frame, errorHandler, reactive } from '@motifx/core';

let warn: jest.SpyInstance;
let unbind: () => void;
let reported: any[];

beforeEach(() => {
    errorHandler.setDevelopmentMode(true);
    reported = [];
    unbind = errorHandler.addListener(e => reported.push(e));
    warn = jest.spyOn(console, 'warn').mockImplementation(() => { });
});

afterEach(() => {
    unbind();
    warn.mockRestore();
    errorHandler.setDevelopmentMode(false);
    document.body.innerHTML = '';
});

const warnings = () => warn.mock.calls.map(c => String(c[0])).filter(l => l.includes('MJX128'));

function mount(make: () => Component) {
    const host = new Component(document.body.appendChild(document.createElement('div')));
    host.build();
    try { host.controls.add(make()); } catch { }
    return host;
}

describe('a component with a member of its own called _rows is built like any other', () => {
    const text = (value: string) => new Component(document.createTextNode(value) as any);
    const orders = () => reactive({ items: [{ id: 1 }, { id: 2 }] });
    const line = (o: { id: number }) => { const li = new Component('li'); li.controls.add(text('order ' + o.id)); return li; };

    class ArrayGrid extends Component {
        _rows = [{ id: 1 }, { id: 2 }];
        constructor() { super('div'); }
        view(): any { return text('rows ' + this._rows.length); }
    }
    class MapGrid extends Component {
        private _rows = new Map([['a', 1]]);
        constructor() { super('div'); }
        view(): any { return text('rows ' + this._rows.size); }
    }
    class ListGrid extends Component {
        _rows = orders();
        constructor() { super('ul'); this.bindings.list(() => this._rows.items, line); }
    }
    const NumberGrid = () => {
        const grid = new Component('div', { onConfig: (s: any) => { s._rows = 3; } } as any);
        grid.controls.add(text('rows 3'));
        return grid;
    };

    test.each([
        ['a class field holding an array', () => new ArrayGrid(), 'rows 2'],
        ['a private Map of a class', () => new MapGrid(), 'rows 1'],
        ['a class field and a list of its own', () => new ListGrid(), 'order 1order 2'],
        ['a function component that sets it in onConfig', NumberGrid, 'rows 3'],
    ])('%s', async (_name, make: () => Component, expected) => {
        const placed = document.body.appendChild(document.createElement('div'));
        const host = new Component(placed);
        host.build();
        host.controls.add(make());
        const page = new Component('section');
        page.controls.add(make());
        host.controls.add(page);
        expect(placed.textContent).toBe(expected + expected);
        expect(reported.filter(e => e.code !== 'MJX128')).toEqual([]);
        await host.dispose();
    });
});

describe.each(['_materialize', '_slice', '_sliceFailed'])('a component with a member of its own called %s is built like any other', (name) => {
    const waitFor = async (done: () => boolean, ms = 3000) => {
        const start = Date.now();
        while (!done()) {
            if (Date.now() - start > ms) throw new Error('timeout');
            await new Promise(r => setTimeout(r, 5));
        }
    };
    const own = ['own'];
    const kinds: Record<string, (row: any) => void> = {
        method: row => { Object.defineProperty(Object.getPrototypeOf(row), name, { value() { return own; }, writable: true, configurable: true }); },
        field: row => { row[name] = own; },
        getter: row => { Object.defineProperty(Object.getPrototypeOf(row), name, { get: () => own, configurable: true }); },
    };
    let made: any[];
    let bad: number[];
    let ids: number[];

    const line = (kind: string) => {
        class Line extends Component {
            constructor(public id: number) {
                super('li');
                kinds[kind](this);
                made.push(this);
                ids.push(id);
            }
            view(): any {
                if (bad.includes(this.id)) throw new Error('line ' + this.id);
                return new Component(document.createTextNode('line ' + this.id) as any);
            }
        }
        return (item: any) => new Line(item.id ?? item) as Component;
    };
    const place = (list: Component) => {
        const host = new Component(document.body.appendChild(document.createElement('div')));
        host.build();
        host.controls.add(list);
        return list.element as HTMLElement;
    };
    const texts = (el: HTMLElement) => Array.from(el.querySelectorAll('li')).map(li => li.textContent);
    const expectOwn = () => { for (const row of made) if (!row.isDisposed) expect(typeof row[name] === 'function' ? row[name]() : row[name]).toBe(own); };

    beforeEach(() => { made = []; ids = []; bad = []; });

    test.each(['method', 'field', 'getter'])('a %s, among the children of an x-chunk element', async (kind) => {
        const ul = new Component('ul', { 'x-chunk': 1 } as any);
        const el = place(ul);
        ul.controls.add(...[1, 2, 3].map(line(kind)));
        await waitFor(() => texts(el).length === 3);
        expect(texts(el)).toEqual(['line 1', 'line 2', 'line 3']);
        expectOwn();
        expect(reported).toEqual([]);
    });

    test.each([
        ['method', 'x-chunk', 1], ['field', 'x-chunk', 1], ['getter', 'x-chunk', 1],
        ['method', 'plain', 0], ['field', 'plain', 0], ['getter', 'plain', 0],
    ])('a %s, in the rows of a list, %s: built rows are kept and a bad one is tried again', async (kind, _list, chunk) => {
        const spy = jest.spyOn(console, 'error').mockImplementation(() => { });
        const lists = [{ items: [1, 2, 3].map(id => ({ id })), next: { id: 4 } }, { items: [1, 2, 3], next: 4 }];
        for (const { items, next } of lists) {
            made = [];
            ids = [];
            bad = [3];
            reported.length = 0;
            const state = reactive({ items: items as any[] });
            const ul = new Component('ul', { 'x-chunk': chunk } as any);
            ul.bindings.list(() => state.items, line(kind));
            const el = place(ul);
            await waitFor(() => texts(el).length === 2 && reported.length === 1);
            const before = Array.from(el.querySelectorAll('li'));
            expect(reported.map(e => [e.code, e.cause?.message])).toEqual([[chunk ? 'MJX130' : 'MJX213', 'line 3']]);
            bad = [];
            state.items.push(next);
            await waitFor(() => texts(el).length >= 4);
            expect(texts(el)).toEqual(['line 1', 'line 2', 'line 3', 'line 4']);
            expect(Array.from(el.querySelectorAll('li')).slice(0, 2)).toEqual(before);
            expect(ids).toEqual([1, 2, 3, 3, 4]);
            expectOwn();
            expect(reported).toHaveLength(1);
        }
        spy.mockRestore();
    });
});

describe('MJX128 reports a class member that hides a ComponentBase member', () => {
    test('build() without super.build: the component would stay empty', () => {
        class EmptyCard extends Component { constructor() { super('div'); } build() { } }
        mount(() => new EmptyCard());
        expect(warnings()).toEqual([expect.stringContaining('EmptyCard overrides build without calling super.build')]);
    });

    test('dispose() without super.dispose: the component would never be torn down', () => {
        class Leaky extends Component { constructor() { super('div'); } async dispose() { } }
        mount(() => new Leaky());
        expect(warnings()).toEqual([expect.stringContaining('Leaky overrides dispose without calling super.dispose')]);
    });

    test('style() with fewer parameters, which TypeScript accepts', () => {
        class Themed extends Component { constructor() { super('div'); } style() { return 'dark'; } }
        mount(() => new Themed());
        expect(warnings()).toEqual([expect.stringContaining('Themed overrides style without calling super.style')]);
    });

    test('an accessor override without super', () => {
        class Ctx extends Component { constructor() { super('div'); } get context(): any { return null; } }
        mount(() => new Ctx());
        expect(warnings()).toEqual([expect.stringContaining('Ctx overrides context without calling super.context')]);
    });

    test('instance fields that hide methods or accessors', () => {
        class Fields extends Component {
            constructor() {
                super('div');
                Object.defineProperty(this, 'isWait', { value: false, writable: true, enumerable: true, configurable: true });
            }
            style: any = 'red';
            dispose: any = async () => { };
        }
        mount(() => new Fields());
        const w = warnings();
        expect(w).toHaveLength(3);
        for (const m of ['style', 'dispose', 'isWait']) {
            expect(w).toContainEqual(expect.stringContaining(`Fields defines '${m}' as an instance field`));
        }
    });

    test.each([
        ['controls', []],
        ['attr', {}],
        ['class', 'card'],
        ['bindings', null],
        ['motif', 1],
        ['element', {}],
        ['parent', 'x'],
    ])('a field that replaces %s', (member, value) => {
        const Replaced = class extends Component { constructor() { super('div'); (this as any)[member] = value; } };
        Object.defineProperty(Replaced, 'name', { value: 'Replaced_' + member });
        mount(() => new Replaced());
        expect(warnings()).toContainEqual(expect.stringContaining(`Replaced_${member} replaces '${member}'`));
    });

    test('reported once per class', () => {
        class Twice extends Component { constructor() { super('div'); } build() { } }
        mount(() => new Twice());
        mount(() => new Twice());
        expect(warnings()).toHaveLength(1);
    });

    test('a component built directly is checked too', () => {
        class Root extends Component { constructor() { super(document.body.appendChild(document.createElement('div'))); } style: any = 'x'; }
        new Root().build();
        expect(warnings()).toEqual([expect.stringContaining("Root defines 'style' as an instance field")]);
    });
});

describe('MJX128 stays silent', () => {
    test('overrides that call super, the intended hooks and view', async () => {
        const order: string[] = [];
        class Good extends Component {
            constructor() { super('div'); }
            build(building?: boolean) { order.push('build'); super.build(building); }
            async dispose(options?: any) { order.push('dispose'); await super.dispose(options); }
            style(content: any) { return super.style(content); }
            get context() { return super.context; }
            initializeComponent() { }
            onBuilt() { }
            onDisposing() { }
            view() { return new Component('span'); }
        }
        class Child extends Good { }
        const good = new Good();
        mount(() => good);
        mount(() => new Child());
        await good.dispose();
        expect(good.isDisposed).toBe(true);
        expect(order).toContain('build');
        expect(order).toContain('dispose');
        expect(warnings()).toEqual([]);
    });

    test('plain components and framework classes', () => {
        const host = mount(() => new Component('p'));
        host.controls.add(new Frame());
        expect(warnings()).toEqual([]);
    });

    test('outside development mode', () => {
        errorHandler.setDevelopmentMode(false);
        class Quiet extends Component { constructor() { super('div'); } build() { } }
        mount(() => new Quiet());
        expect(warnings()).toEqual([]);
    });

    test('the component still behaves as before; the warning only reports', () => {
        class EmptyCard extends Component { constructor() { super('div'); } build() { } view() { return new Component('b'); } }
        const host = mount(() => new EmptyCard());
        expect((host.element as HTMLElement).querySelector('b')).toBeNull();
        expect(reported).toEqual([]);
    });
});
