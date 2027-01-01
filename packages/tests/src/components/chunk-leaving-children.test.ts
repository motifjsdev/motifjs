/**
 * @jest-environment jsdom
 */
import { Application, Component, Frame } from '@motifx/core';

const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
const until = async (done: () => boolean) => { for (let i = 0; i < 400 && !done(); i++) await tick(5); };

let app: Application;
let page: Component;
beforeEach(() => {
    ended.length = 0;
    app = Application.CreateBuilder().build();
    page = new Component('main');
    app.run(document.body.appendChild(document.createElement('div')), page);
});
afterEach(async () => {
    await app.dispose();
    document.body.innerHTML = '';
});

const texts = (c: Component) => Array.from((c.element as HTMLElement).querySelectorAll('li')).map(e => e.textContent).join('');
const note = (text: string) => {
    const c = new Component('li');
    (c.element as HTMLElement).textContent = text;
    return c;
};
const ended: string[] = [];
const leaving = (c: Component, leave: number) => {
    c.motif.options.transition!.out({ keyframes: [{ opacity: 1 }, { opacity: 0 }], options: leave });
    (c.element as any).animate = () => {
        const animation: any = new EventTarget();
        animation.finished = new Promise<void>(r => {
            const end = (type: string) => { clearTimeout(timer); ended.push(type); animation.dispatchEvent(new Event(type)); r(); };
            const timer = setTimeout(() => end('finish'), leave);
            animation.cancel = () => end('cancel');
        });
        return animation;
    };
    return c;
};
const built = async (...rows: Component[]) => {
    const from = new Component('ol');
    from.controls.add(...rows);
    page.controls.add(from);
    await tick();
    for (const row of rows) from.controls.silentDetach(row);
    return rows;
};
const chunked = (chunk: number) => {
    const ul = new Component('ul', { 'x-chunk': chunk } as any);
    page.controls.add(ul);
    return ul;
};
const settled = async (c: Component, want: string, leave: number) => {
    await until(() => texts(c) === want);
    await tick(leave + 60);
    expect(texts(c)).toBe(want);
};

describe('children that are already built wait for their x-chunk turn', () => {
    describe.each([10, 150])('with a leave transition of %i ms', (leave) => {
        test('moved from another container: every row is shown, as the same component and element', async () => {
            const rows = await built(...['a', 'b', 'c', 'd'].map(t => leaving(note(t), leave)));
            const elements = rows.map(row => row.element);
            const ul = chunked(2);
            ul.controls.add(...rows);
            await settled(ul, 'abcd', leave);
            expect(ul.controls.items).toEqual(rows);
            expect(rows.map(row => row.element)).toEqual(elements);
            expect(rows.map(row => [row.isWait, row.isVisible])).toEqual(rows.map(() => [false, true]));
        });

        test.each([['at once', false], ['on a later turn', true]])('the application writes isWait = false %s: every row is shown', async (_when, later) => {
            const rows = await built(...['a', 'b', 'c', 'd'].map(t => leaving(note(t), leave)));
            const ul = chunked(2);
            ul.controls.add(...rows);
            if (later) await tick(2);
            for (const row of rows) row.isWait = false;
            await settled(ul, 'abcd', leave);
        });

        test.each([[undefined], ['out-in']])('a page that a Frame under x-chunk navigates to, transition mode %s, and isWait = false is written: it is shown', async (mode) => {
            const [card] = await built(leaving(note('A'), leave));
            const box = new Component('div', { 'x-chunk': 1, ...(mode ? { transition: { mode } } : {}) } as any);
            const frame = new Frame();
            box.controls.add(note('x'), frame as any);
            page.controls.add(box);
            frame.navigate(card as any);
            card.isWait = false;
            await settled(box, 'xA', leave);
        });
    });

    test.each(['silentDetach', 'detach'] as const)('taken out with %s, isWait = false written and added again: it is shown at the end', async (take) => {
        const rows = await built(...['a', 'b', 'c', 'd'].map(note));
        const ul = chunked(1);
        ul.controls.add(...rows);
        void ul.controls[take](rows[2]);
        rows[2].isWait = false;
        ul.controls.add(rows[2]);
        await settled(ul, 'abdc', 0);
    });
});

describe('a built child that is put back while it leaves', () => {
    const list = (...rows: Component[]) => {
        const ul = new Component('ul');
        ul.controls.add(...rows);
        page.controls.add(ul);
        return ul;
    };

    test('moved to another list while it waits: its leave animation is stopped and it stays there', async () => {
        const row = leaving(note('a'), 150);
        list(row);
        const archive = list();
        await tick(20);
        const element = row.element;
        row.isWait = true;
        await tick(20);
        archive.controls.add(row);
        row.isWait = false;
        await tick();
        expect(ended).toEqual(['cancel']);
        await settled(archive, 'a', 150);
        expect(row.element).toBe(element);
        expect([row.isVisible, row.isWait, row.parent]).toEqual([true, false, archive]);
    });

    test('put in an x-chunk list: its leave animation is stopped on its turn', async () => {
        const rows = await built(leaving(note('a'), 400), leaving(note('b'), 400));
        const ul = chunked(1);
        ul.controls.add(...rows);
        await until(() => texts(ul) === 'ab');
        await tick();
        expect(ended).toEqual(['cancel']);
        await settled(ul, 'ab', 400);
    });

    test.each([
        ['isWait = true is written again', (row: Component, _to: Component) => { row.isWait = true; }],
        ['it is added again', (row: Component, to: Component) => { to.controls.add(row); }],
    ])('moved while it is being disposed and %s: nothing stays on the page', async (_what, act) => {
        const row = note('a');
        (row.motif.options.transition as any).classes = { name: 'fade', duration: 60 };
        list(row);
        const archive = list();
        await tick(20);
        const element = row.element as HTMLElement;
        void row.dispose();
        row.isWait = true;
        archive.controls.add(row);
        row.isWait = false;
        act(row, archive);
        await until(() => row.isDisposed && !element.isConnected);
        await tick(100);
        expect(row.isDisposed).toBe(true);
        expect(element.isConnected).toBe(false);
    });
});
