import * as motif from '@motifx/core';
import { Component, errorHandler, reactive } from '@motifx/core';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const jsx = require('../../../compiler/dist/index.cjs');
const CompilerCtor = jsx.Compiler || jsx.default?.Compiler || jsx.default;

const view = (tag: string, s: any) => {
    const code = new CompilerCtor().start(`import { Component } from '@motifx/core'; export const make = (s) => ${tag};`, 'V.tsx').code
        .replace(/import\s*\{([^}]*)\}\s*from\s*["']@motifx\/core["'];?/g, (_: string, names: string) => `const {${names.replace(/\bas\b/g, ':')}} = motif;`)
        .replace(/^export\s+/gm, '');
    return new Function('motif', `${code}\nreturn make;`)(motif)(s);
};

const tick = () => new Promise(r => setTimeout(r, 0));

describe.each([['undefined', undefined], ['null', null]])('a bound value that is %s', (_, empty) => {
    let root: Component;
    let host: HTMLElement;
    let reported: any[];
    let off: () => void;
    let spy: jest.SpyInstance;

    beforeEach(() => {
        spy = jest.spyOn(console, 'error').mockImplementation(() => { });
        reported = [];
        off = errorHandler.addListener((e: any) => { reported.push(e); });
        host = document.body.appendChild(document.createElement('div'));
        root = new Component(host);
        root.build();
    });

    afterEach(async () => {
        await root.dispose();
        off();
        spy.mockRestore();
        host.remove();
    });

    const add = (tag: string, bind: (c: any) => void, inner = '') => {
        const c: any = new Component(tag);
        if (inner) c.element.innerHTML = inner;
        bind(c);
        root.controls.add(c);
        return c.element as any;
    };
    const both = async (tag: string, bind: (c: any, s: any) => void, read: (el: any) => any, inner = '') => {
        const start = reactive<{ v: any }>({ v: empty });
        const later = reactive<{ v: any }>({ v: 'abc' });
        const a = add(tag, c => bind(c, start), inner);
        const b = add(tag, c => bind(c, later), inner);
        await tick();
        expect(read(b)).toBe('abc');
        later.v = empty;
        await tick();
        const result = [read(a), read(b)];
        later.v = 'abc';
        await tick();
        expect(read(b)).toBe('abc');
        return result;
    };

    test.each(['input', 'textarea'])('empties a %s', async tag => {
        expect(await both(tag, (c, s) => c.bindings.add('value', () => s.v), el => el.value)).toEqual(['', '']);
        expect(await both(tag, (c, s) => c.bindings.value(() => s.v), el => el.value)).toEqual(['', '']);
        expect(await both(tag, (c, s) => c.bindings.model(s, 'v'), el => el.value)).toEqual(['', '']);
        expect((await both(tag, (c, s) => c.attr.add({ value: () => s.v }), el => el.value))).toEqual(['', '']);
    });

    test('selects the empty option of a select', async () => {
        const options = '<option value="abc">abc</option><option value="">choose</option>';
        expect(await both('select', (c, s) => c.bindings.model(s, 'v'), el => el.selectedOptions[0]?.textContent, options)).toEqual(['choose', 'choose']);
    });

    test('empties bound HTML', async () => {
        expect(await both('p', (c, s) => c.bindings.html(() => s.v), el => el.innerHTML)).toEqual(['', '']);
        expect(await both('p', (c, s) => c.bindings.add('innerHTML', s, 'v'), el => el.innerHTML)).toEqual(['', '']);
    });

    test.each(['innerHTML', 'textContent'])('empties %s given as an attribute', async key => {
        expect(await both('p', (c, s) => c.attr.add({ [key]: () => s.v }), el => el.innerHTML)).toEqual(['', '']);
    });

    test('an attribute that never had a value leaves the content alone', async () => {
        const el = add('p', c => c.attr.add({ innerHTML: () => empty }), '<b>x</b>');
        await tick();
        expect(el.innerHTML).toBe('<b>x</b>');
    });

    test.each([['p', 'title', 'title'], ['input', 'placeholder', 'placeholder'], ['p', 'className', 'class'], ['label', 'htmlFor', 'for'], ['p', 'id', 'id']])('removes the attribute behind <%s> %s', async (tag, property, attribute) => {
        expect(await both(tag, (c, s) => c.bindings.add(property, () => s.v), el => el.getAttribute(attribute))).toEqual([null, null]);
    });

    test('an image asks for no address', async () => {
        const state = reactive<{ src: any }>({ src: empty });
        const el = add('img', c => c.bindings.model(state, 'src'));
        await tick();
        expect(el.hasAttribute('src')).toBe(false);
        state.src = 'a.png';
        await tick();
        expect(el.getAttribute('src')).toBe('a.png');
        state.src = empty;
        await tick();
        expect(el.hasAttribute('src')).toBe(false);
    });

    test('a component with its own value and a custom element get the value as it is', async () => {
        const seen: any[] = [];
        const c: any = new Component('div');
        Object.defineProperty(c, 'value', { set: v => seen.push(v), get: () => undefined });
        c.bindings.add('value', () => empty);
        root.controls.add(c);
        const custom = add('x-field', x => { x.element.label = 'a'; x.element.value = 'b'; x.bindings.add('label', () => empty); x.bindings.add('value', () => empty); });
        await tick();
        expect(seen).toEqual([empty]);
        expect([custom.label, custom.value]).toEqual([empty, empty]);
    });

    test('boolean and number properties keep the conversion of the browser', async () => {
        const el = add('input', c => { c.bindings.add('disabled', () => empty); c.bindings.add('tabIndex', () => empty); });
        await tick();
        expect(el.disabled).toBe(false);
        expect(el.tabIndex).toBe(0);
    });

    test('a progress bar reports no error', async () => {
        const state = reactive<{ v: any }>({ v: 0.5 });
        const el = add('progress', c => c.bindings.add('value', () => state.v));
        await tick();
        expect(el.value).toBe(0.5);
        state.v = empty;
        await tick();
        expect(el.value).toBe(0);
        expect(reported).toEqual([]);
    });

    test('zero, false and the empty string are written as they are', async () => {
        const state = reactive<{ v: any }>({ v: 0 });
        const input = add('input', c => c.bindings.add('value', () => state.v));
        const html = add('p', c => c.bindings.html(() => state.v));
        await tick();
        expect([input.value, html.innerHTML]).toEqual(['0', '0']);
        state.v = false;
        await tick();
        expect([input.value, html.innerHTML]).toEqual(['false', 'false']);
    });

    test.each([
        ['<input value={s.v}/>', 'value'], ['<input x-value={s.v}/>', 'value'], ['<input value={() => s.v}/>', 'value'],
        ['<textarea value={s.v}/>', 'value'], ['<textarea x-model={s.v}/>', 'value'],
        ['<p x-html={s.v}/>', 'innerHTML'], ['<p x-html={() => s.v}/>', 'innerHTML'], ['<p innerHTML={s.v}/>', 'innerHTML'],
    ])('JSX %s shows nothing', async (tag, property) => {
        const s = reactive<{ v: any }>({ v: empty });
        const el = add('main', c => c.controls.add(view(tag, s)));
        const target = el.firstElementChild;
        await tick();
        expect(target[property]).toBe('');
        s.v = 'abc';
        await tick();
        expect(target[property]).toBe('abc');
        s.v = empty;
        await tick();
        expect(target[property]).toBe('');
    });
});
