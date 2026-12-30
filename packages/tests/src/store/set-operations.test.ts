import { deserialize, serialize } from 'node:v8';
import { asReadonly, effect, isReadonly, reactive } from '@motifx/core';

const settle = () => new Promise(r => setTimeout(r, 0));
const isReactive = (v: any) => !!v && v[Symbol.for('motif.isReactive')] === true;
const native = typeof (Set.prototype as any).union === 'function' ? describe : describe.skip;
const names = ['union', 'intersection', 'difference', 'symmetricDifference', 'isSubsetOf', 'isSupersetOf', 'isDisjointFrom'];

const plain = (result: any) => result instanceof Set ? [...result] : result;

native.each(names)('reactive Set %s', (name) => {
    const runsAfter = async (left: any, right: any, change: () => void) => {
        let runs = 0;
        const stop = effect(() => { runs++; left[name](right); });
        change();
        await settle();
        stop();
        return runs;
    };

    it('gives the native result', () => {
        const left = new Set([1, 2, 3]);
        for (const right of [new Set([2, 3, 4]), new Set([1, 2, 3, 4]), new Set([1]), new Set([9]), new Set<number>()]) {
            const expected = plain((left as any)[name](right));
            expect(plain((reactive(left) as any)[name](right))).toStrictEqual(expected);
            expect(plain((reactive(left) as any)[name](reactive(right)))).toStrictEqual(expected);
            expect(plain((asReadonly(left) as any)[name](asReadonly(right)))).toStrictEqual(expected);
        }
    });

    it('wakes its reader when either set changes', async () => {
        const left = reactive(new Set([1, 2]));
        const right = reactive(new Set([2]));
        expect(await runsAfter(left, new Set([2]), () => left.add(3))).toBe(2);
        expect(await runsAfter(left, right, () => right.add(3))).toBe(2);
        expect(await runsAfter(asReadonly(left), right, () => left.delete(1))).toBe(2);
        expect(await runsAfter(left, right, () => { left.add(2); right.delete(99); })).toBe(1);
    });

    it('matches the same object whether it comes raw, reactive or read-only', () => {
        const notes = [{ id: 1 }, { id: 2 }, { id: 3 }];
        const left = reactive(new Set(notes.slice(0, 2)));
        const other = new Set(notes.slice(1));
        const expected = plain((new Set(notes.slice(0, 2)) as any)[name](other));
        const ids = (value: any) => Array.isArray(value) ? value.map(n => n.id) : value;
        for (const right of [other, reactive(other), asReadonly(other), new Set([...reactive(other)]), new Set([...asReadonly(other)])]) {
            expect(ids(plain((left as any)[name](right)))).toStrictEqual(ids(expected));
        }
    });

    it('leaves both sets as they were and refuses a value that is not a set', () => {
        const left = new Set([1, 2]);
        const right = new Set([2, 3]);
        (reactive(left) as any)[name](reactive(right));
        expect([[...left], [...right]]).toStrictEqual([[1, 2], [2, 3]]);
        expect(() => (reactive(left) as any)[name]([2])).toThrow(TypeError);
        expect(() => (reactive(left) as any)[name](undefined)).toThrow(TypeError);
    });
});

native('the result of a reactive Set operation', () => {
    it('is a new plain set that can be changed inside the effect that made it', async () => {
        const a = reactive(new Set([1]));
        let runs = 0;
        let size = 0;
        const stop = effect(() => {
            runs++;
            const all = (a as any).union(new Set([2]));
            if (all.size) all.add(99);
            size = all.size;
        });
        await settle();
        expect([runs, size, a.size]).toStrictEqual([1, 3, 1]);
        a.add(5);
        await settle();
        expect([runs, size]).toStrictEqual([2, 4]);
        stop();
    });

    it('can be copied by the structured clone algorithm', () => {
        const sent = (value: any) => JSON.stringify([...deserialize(serialize(value))]);
        const left = reactive(new Set<any>([{ id: 1 }]));
        expect(() => serialize(left)).toThrow();
        expect(sent((left as any).union(new Set([2])))).toBe('[{"id":1},2]');
        expect(sent((asReadonly(new Set([1])) as any).union(new Set([2])))).toBe('[1,2]');
    });

    it('holds each element the way its own set gives it', () => {
        const raw = [{ id: 1 }, { id: 2 }, { id: 3 }];
        const left = reactive(new Set(raw.slice(0, 2)));
        const right = new Set(raw.slice(1));
        const both: any[] = [...(left as any).union(reactive(right))];
        expect(both.length).toBe(3);
        expect([both[0], both[1]]).toStrictEqual([raw[0], raw[1]]);
        expect(both.map(isReactive)).toStrictEqual([false, false, true]);
        const seen: any[] = [...(left as any).union(asReadonly(right))];
        expect(isReadonly(seen[2])).toBe(true);
        expect(() => { seen[2].id = 9; }).toThrow('MJX212');
    });

    it.each(names)('%s matches elements that were taken from a reactive list', (name) => {
        const raw = [{ id: 1 }, { id: 2 }, { id: 3 }];
        const list = reactive(raw.slice());
        const expected = plain((new Set(raw.slice(0, 2)) as any)[name](new Set(raw.slice(1))));
        const ids = (value: any) => Array.isArray(value) ? value.map(n => n.id) : value;
        const left = reactive(new Set(list.slice(0, 2)));
        for (const right of [new Set(list.slice(1)), new Set(raw.slice(1)), reactive(new Set(raw.slice(1)))]) {
            const result = plain((left as any)[name](right));
            expect(ids(result)).toStrictEqual(ids(expected));
            if (Array.isArray(result) && result[0].id < 3) expect(isReactive(result[0])).toBe(true);
        }
    });

    it('keeps the data plain when it is written into a model', () => {
        const note = { id: 1 };
        const raw = { a: new Set([note]), all: new Set<any>() };
        const state = reactive(raw);
        state.all = (state.a as any).union(new Set([...state.a]));
        expect([...raw.all][0]).toBe(note);
        expect(raw.all.size).toBe(1);
    });

    it('does not open the elements of a view to writing', () => {
        const raw = { a: new Set([{ id: 1 }]) };
        const all = (asReadonly(reactive(raw)).a as any).union(new Set([2]));
        expect(() => { [...all][0].id = 2; }).toThrow('MJX212');
        all.add(3);
        expect([all.size, raw.a.size, [...raw.a][0].id]).toStrictEqual([3, 1, 1]);
    });

    it('takes a Map by its keys and is not woken by its values', async () => {
        const map = reactive(new Map([[1, 'a']]));
        const set = reactive(new Set([1, 2]));
        const seen: number[] = [];
        const stop = effect(() => { seen.push((set as any).intersection(map).size); });
        map.set(1, 'b');
        await settle();
        map.set(2, 'c');
        await settle();
        expect(seen).toStrictEqual([1, 2]);
        stop();
    });
});

describe('a subclass with a method named like a built-in one', () => {
    it('runs its own method with all arguments on a Set', () => {
        class Tags extends Set<number> {
            #extra = 10;
            union(a: any, b?: any): any { return a + b + this.size + this.#extra; }
        }
        const state = reactive({ tags: new Tags([1]) });
        expect((state.tags as any).union(1, 2)).toBe(14);
        expect((asReadonly(state).tags as any).union(1, 2)).toBe(14);
    });

    it('runs its own getOrInsert and getOrInsertComputed on a Map', () => {
        class Shelf extends Map<number, string> {
            getOrInsert(key: number) { if (!this.has(key)) this.set(key, `new ${key}`); return this.get(key)!; }
            getOrInsertComputed(key: number, create: (key: number, size: number) => string) { return create(key, this.size); }
        }
        const shelf: any = reactive({ shelf: new Shelf() }).shelf;
        expect(shelf.getOrInsert(1)).toBe('new 1');
        expect(shelf.getOrInsertComputed(2, (key: number, size: number) => `${key}/${size}`)).toBe('2/1');
    });

    it('runs its own method with all arguments on a Map', () => {
        class Shelf extends Map<number, string> {
            union(a: number, b: number) { return a + b + this.size; }
        }
        const shelf = reactive({ shelf: new Shelf([[1, 'a']]) }).shelf as any;
        expect(shelf.union(1, 2)).toBe(4);
    });
});
