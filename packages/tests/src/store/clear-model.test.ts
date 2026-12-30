import { asReadonly, clearModel, effect, reactive } from '@motifx/core';

const settle = () => new Promise(r => setTimeout(r, 0));

describe.each([['the reactive object', true], ['the plain object', false]])('clearModel given %s', (_, viaProxy) => {
    const given = (raw: any) => viaProxy ? reactive(raw) : raw;

    it('clears an object that holds itself', () => {
        const raw: any = { title: 'a' };
        raw.self = raw;
        const before = reactive(raw);
        void before.self;
        clearModel(given(raw));
        expect(reactive(raw)).not.toBe(before);
    });

    it('clears a tree whose children point to their parent', () => {
        const folder: any = { name: 'root', notes: [] };
        for (let i = 0; i < 3; i++) folder.notes.push({ id: i, folder });
        const before = reactive(folder);
        const notes = before.notes;
        const note = notes[1];
        void note.folder;
        clearModel(given(folder));
        expect(reactive(folder)).not.toBe(before);
        expect(reactive(folder.notes)).not.toBe(notes);
        expect(reactive(folder.notes[1])).not.toBe(note);
    });

    it('clears a chain of 50 000 objects', () => {
        const head: any = {};
        let last = head;
        for (let i = 0; i < 50000; i++) last = last.next = {};
        let walk: any = reactive(head);
        while (walk.next) walk = walk.next;
        clearModel(given(head));
        expect(reactive(last)).not.toBe(walk);
    });

    it('clears an object used in two places once', () => {
        const shared = { n: 1 };
        const raw = { a: shared, b: shared };
        const before = reactive(raw).a;
        clearModel(given(raw));
        expect(reactive(shared)).not.toBe(before);
    });

    it('clears a reactive object under one that was never read', () => {
        const note = { id: 1 };
        const raw = { page: { note } };
        const before = reactive(note);
        clearModel(given(raw));
        expect(reactive(note)).not.toBe(before);
    });

    it('clears the objects inside a Map and a Set', () => {
        const one: any = { id: 1 };
        const two: any = { id: 2 };
        const raw: any = { byId: new Map([[1, one]]), picked: new Set([two]) };
        one.owner = raw;
        const state = reactive(raw);
        const first = state.byId.get(1);
        const second = [...state.picked][0];
        clearModel(given(raw));
        expect(reactive(one)).not.toBe(first);
        expect(reactive(two)).not.toBe(second);
    });

    it('keeps the values and the running effects', async () => {
        const raw: any = { title: 'a', child: { n: 1 } };
        raw.child.parent = raw;
        const state = reactive(raw);
        const seen: any[] = [];
        const stop = effect(() => { seen.push([state.title, state.child.n]); });
        clearModel(given(raw));
        expect(raw.title).toBe('a');
        expect(raw.child.n).toBe(1);
        const fresh = reactive(raw);
        fresh.title = 'b';
        await settle();
        fresh.child.n = 2;
        await settle();
        expect(seen).toStrictEqual([['a', 1], ['b', 1], ['b', 2]]);
        stop();
    });

    it('does not subscribe the effect it is called in', async () => {
        const raw = { title: 'a', child: { n: 1 } };
        const state = reactive(raw);
        let runs = 0;
        const stop = effect(() => { runs++; clearModel(viaProxy ? state : raw); });
        const fresh = reactive(raw);
        fresh.title = 'b';
        fresh.child.n = 2;
        await settle();
        expect(runs).toBe(1);
        stop();
    });
});

describe('clearModel', () => {
    it('ignores values that are not objects', () => {
        for (const value of [null, undefined, 0, 'text', true]) expect(() => clearModel(value)).not.toThrow();
    });

    it('can be called twice with the same reactive object', () => {
        const raw: any = { child: { n: 1 }, byId: new Map([[1, { id: 1 }]]) };
        raw.child.parent = raw;
        const old = reactive(raw);
        const oldMap = old.byId;
        const oldArray = reactive([{ id: 1 }]);
        clearModel(old);
        clearModel(old);
        clearModel(oldMap);
        clearModel(oldMap);
        clearModel(oldArray);
        clearModel(oldArray);
        expect(reactive(raw)).not.toBe(old);
    });

    it('leaves a read-only view working', () => {
        const raw: any = { n: 1 };
        raw.self = raw;
        const view = asReadonly(raw);
        reactive(raw);
        clearModel(view);
        reactive(raw).n = 2;
        expect(view.n).toBe(2);
        expect(asReadonly(raw)).toBe(view);
    });

    describe('a reactive value taken before the call', () => {
        const taken = () => {
            const raw = { list: [{ id: 1 }], byId: new Map([[1, { id: 1 }]]), picked: new Set([1]), note: { id: 1 } };
            const state = reactive(raw);
            const old = { state, list: state.list, byId: state.byId, picked: state.picked, note: state.note };
            clearModel(state);
            return { raw, old };
        };

        it('still reads and changes its array', () => {
            const { raw, old } = taken();
            expect(old.list.map(n => n.id)).toStrictEqual([1]);
            old.list.push({ id: 2 });
            old.list[2] = { id: 3 };
            expect(raw.list.map(n => n.id)).toStrictEqual([1, 2, 3]);
            expect(old.list.length).toBe(3);
        });

        it('still reads and changes its Map and Set', () => {
            const { raw, old } = taken();
            expect(old.byId.get(1)!.id).toBe(1);
            old.byId.set(2, { id: 2 });
            old.picked.add(2);
            old.picked.delete(1);
            expect([...raw.byId.keys()]).toStrictEqual([1, 2]);
            expect([...raw.picked]).toStrictEqual([2]);
            expect([...old.byId.values()].map(n => n.id)).toStrictEqual([1, 2]);
        });

        it('gives the new reactive object when it is passed to reactive', () => {
            const { raw, old } = taken();
            const fresh = reactive(raw.note);
            expect(fresh).not.toBe(old.note);
            expect(reactive(old.note)).toBe(fresh);
        });

        it('is stored plain when it is written into another object', () => {
            const { raw, old } = taken();
            const target: any = { note: null };
            reactive(target).note = old.note;
            expect(target.note).toBe(raw.note);
        });

        it('changes a field without waking the readers', async () => {
            const { raw, old } = taken();
            const fresh = reactive(raw.note);
            let runs = 0;
            const stop = effect(() => { runs++; void fresh.id; });
            old.note.id = 5;
            await settle();
            expect([raw.note.id, runs]).toStrictEqual([5, 1]);
            stop();
        });

        it('wakes the readers of the array, Map and Set through their methods', async () => {
            const { raw, old } = taken();
            const fresh = reactive(raw);
            const seen: number[][] = [];
            const stop = effect(() => { seen.push([fresh.list.length, fresh.byId.size, fresh.picked.size]); });
            old.list.push({ id: 2 });
            old.byId.set(2, { id: 2 });
            old.picked.add(2);
            await settle();
            expect(seen).toStrictEqual([[1, 1, 1], [2, 2, 2]]);
            stop();
        });
    });
});
