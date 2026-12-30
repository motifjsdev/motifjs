import { runInNewContext } from 'node:vm';
import { Application, asReadonly, clearModel, deepClone, effect, reactive } from '@motifx/core';
import { onWrite } from '@motifx/core/devtools';

const settle = () => new Promise(r => setTimeout(r, 0));
const foreign = (code: string) => runInNewContext(code);
const native = typeof (Set.prototype as any).union === 'function' ? it : it.skip;

describe('collections created in another window', () => {
    it('are not instances of the classes of this window', () => {
        expect(foreign('new Set()') instanceof Set).toBe(false);
        expect(foreign('new Map()') instanceof Map).toBe(false);
    });

    native('Set operations give the native result', () => {
        const state = reactive({ tags: foreign('new Set([1, 2])') as any });
        expect([...state.tags.union(new Set([2, 3]))]).toEqual([1, 2, 3]);
        expect([...state.tags.intersection(new Set([2, 3]))]).toEqual([2]);
        expect(state.tags.isSubsetOf(new Set([1, 2, 3]))).toBe(true);
        expect([...(reactive(new Set([2, 5])) as any).union(state.tags)]).toEqual([2, 5, 1]);
    });

    native('Set operations wake their reader and match raw and reactive objects', async () => {
        const item = { id: 1 };
        const tags = foreign('new Set()') as any;
        tags.add(item);
        const state = reactive({ tags, item });
        expect(state.tags.isSupersetOf(new Set([state.item]))).toBe(true);
        let runs = 0;
        const stop = effect(() => { runs++; state.tags.union(new Set([9])); });
        state.tags.add(5);
        await settle();
        stop();
        expect(runs).toBe(2);
    });

    native('one given to a Set operation matches the raw objects inside it', () => {
        const item = { id: 1 };
        const tags = foreign('new Set()') as any;
        tags.add(item);
        const state = reactive({ tags });
        const own = reactive(new Set([item])) as any;
        expect(own.intersection(state.tags).size).toBe(1);
        expect(own.union(state.tags).size).toBe(1);
    });

    native('a Set operation on a read-only view does not hand out the raw objects', () => {
        const item = { id: 1 };
        const tags = foreign('new Set()') as any;
        tags.add(item);
        const [found] = asReadonly({ tags }).tags.union(new Set()) as any;
        expect(() => { found.id = 2; }).toThrow('MJX212');
        expect(item.id).toBe(1);
    });

    it('Map entries, keys and forEach give the keys with their values', () => {
        const prices = reactive({ prices: foreign('new Map([["a", { price: 1 }], ["b", { price: 2 }]])') as Map<string, any> }).prices;
        expect([...prices].map(([key, value]) => [key, value.price])).toEqual([['a', 1], ['b', 2]]);
        expect([...prices.entries()].map(([key, value]) => key + value.price)).toEqual(['a1', 'b2']);
        expect([...prices.keys()]).toEqual(['a', 'b']);
        const seen: any[] = [];
        prices.forEach((value, key) => seen.push([key, value.price]));
        expect(seen).toEqual([['a', 1], ['b', 2]]);
    });

    it('reading the keys of a Map is not woken by a changed value', async () => {
        const state = reactive({ prices: foreign('new Map([["a", 1]])') as Map<string, any> });
        let runs = 0;
        const stop = effect(() => { runs++; void [...state.prices.keys()]; });
        state.prices.set('a', 2);
        await settle();
        expect(runs).toBe(1);
        state.prices.set('b', 1);
        await settle();
        stop();
        expect(runs).toBe(2);
    });

    it('every write to a Map or a Set wakes the readers of its size, values and members', async () => {
        const state = reactive({ map: foreign('new Map([["a", { n: 1 }]])') as Map<any, any>, set: foreign('new Set([1])') as Set<any> });
        const seen: any[] = [];
        const stop = effect(() => { seen.push([state.map.size, state.map.get('a')?.n, state.map.has('b'), state.set.size, state.set.has(2)]); });
        for (const write of [
            () => { state.map.get('a').n = 5; },
            () => { state.map.set('b', 1); },
            () => { state.set.add(2); },
            () => { state.map.delete('a'); },
            () => { state.map.clear(); state.set.clear(); },
        ]) {
            write();
            await settle();
        }
        stop();
        expect(seen).toEqual([
            [1, 1, false, 1, false],
            [1, 5, false, 1, false],
            [2, 5, true, 1, false],
            [2, 5, true, 2, true],
            [1, undefined, true, 2, true],
            [0, undefined, false, 0, false],
        ]);
    });

    it('a read-only view of a Map refuses writes and does not hand out the raw keys', () => {
        const key = { id: 1 };
        const map = foreign('new Map()') as Map<any, any>;
        map.set(key, { n: 1 });
        const view = asReadonly({ map }).map as any;
        expect(() => view.set('x', 1)).toThrow('MJX212');
        expect(() => view.delete(key)).toThrow('MJX212');
        expect(() => view.clear()).toThrow('MJX212');
        const [found] = view.keys();
        expect(() => { found.id = 2; }).toThrow('MJX212');
        const [[entryKey]] = view;
        expect(() => { entryKey.id = 2; }).toThrow('MJX212');
        expect(key.id).toBe(1);
    });

    it('devtools hears what a Map lost', async () => {
        const app = Application.CreateBuilder().build();
        app.useDevelopment(true);
        const writes: any[] = [];
        const off = onWrite(write => { writes.push(write); });
        try {
            const { map } = reactive({ map: foreign('new Map([["a", 1], ["b", 3]])') as Map<string, number> });
            map.delete('a');
            map.clear();
        } finally {
            off();
            app.useDevelopment(false);
            await app.dispose();
            delete (globalThis as any).__MOTIF_DEV__;
        }
        expect(writes.map(write => write.kind)).toEqual(['delete', 'clear']);
        expect(writes[0].previous).toBe(1);
        expect(Array.from(writes[1].removed as any[], entry => [...entry])).toEqual([['b', 3]]);
    });

    it('deepClone copies them, and dates, patterns and errors', () => {
        const source = foreign('({ map: new Map([["a", { x: 1 }]]), set: new Set([1]), date: new Date(5), pattern: /a/g, error: new TypeError("bad") })');
        const copy = deepClone(source) as any;
        for (const key of Object.keys(source)) expect(copy[key]).not.toBe(source[key]);
        expect(copy.map.get('a')).toEqual({ x: 1 });
        expect(copy.map.get('a')).not.toBe(source.map.get('a'));
        expect([...copy.set]).toEqual([1]);
        expect(copy.date.getTime()).toBe(5);
        expect(copy.pattern.test('a')).toBe(true);
        expect(copy.error.message).toBe('bad');
    });

    it('clearModel reaches the objects inside them', async () => {
        const state = reactive({ prices: foreign('new Map([["a", { price: 1 }]])') as Map<string, any> });
        const price = state.prices.get('a');
        let runs = 0;
        effect(() => { runs++; void price.price; });
        clearModel(state);
        price.price = 2;
        await settle();
        expect(runs).toBe(1);
    });

    it('clearModel reaches the objects inside a Set', async () => {
        const state = reactive({ tags: foreign('new Set([{ n: 1 }])') as Set<any> });
        const [tag] = state.tags;
        let runs = 0;
        effect(() => { runs++; void tag.n; });
        clearModel(state);
        tag.n = 2;
        await settle();
        expect(runs).toBe(1);
    });

    it.each(['Map', 'Set', 'Date', 'RegExp', 'Error'])('a class instance that only calls itself a %s is copied and cleared as an object', (tag) => {
        class Named { size = 3; get [Symbol.toStringTag]() { return tag; } }
        const source = new Named();
        const copy = deepClone({ value: source }) as any;
        expect(copy.value).not.toBe(source);
        expect(copy.value).toBeInstanceOf(Named);
        expect(copy.value.size).toBe(3);
        expect(() => clearModel(reactive({ value: source }))).not.toThrow();
    });

    it('an object that only calls itself a Map is copied as an object', () => {
        const copy = deepClone({ value: { [Symbol.toStringTag]: 'Map', size: 3 } }) as any;
        expect(copy.value.size).toBe(3);
    });
});
